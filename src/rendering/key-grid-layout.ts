import {
  DeviceType,
  type Coordinates,
  type Device,
  type Size,
} from "@elgato/streamdeck";

const SDK_KEY_IMAGE_SIZE = 144;

export interface KeyGridSize {
  readonly columns: number;
  readonly rows: number;
}

export interface KeyGridLayout extends KeyGridSize {
  readonly cacheKey: string;
  readonly columnGaps: readonly number[];
  readonly keyHeight: number;
  readonly keyWidth: number;
  readonly originColumn: number;
  readonly originRow: number;
  readonly outputKeyHeight: number;
  readonly outputKeyWidth: number;
  readonly rowGaps: readonly number[];
}

type DeviceDescriptor = Pick<Device, "size" | "type">;

interface DeviceKeyProfile {
  readonly columnGaps: readonly number[];
  readonly keyHeight: number;
  readonly keyWidth: number;
  readonly rowGaps: readonly number[];
  readonly size: Size;
}

// The Stream Deck SDK identifies the device and its logical matrix, but does
// not expose the pixel pitch between keys. These profiles come from Elgato's
// published HID unit pixel layouts. Per-seam arrays preserve layouts whose
// integer gaps alternate, such as Stream Deck + XL.
const DEVICE_KEY_PROFILES: Readonly<
  Partial<Record<DeviceType, DeviceKeyProfile>>
> = {
  [DeviceType.StreamDeck]: {
    size: { columns: 5, rows: 3 },
    keyWidth: 72,
    keyHeight: 72,
    columnGaps: [25, 25, 25, 25],
    rowGaps: [25, 25],
  },
  [DeviceType.StreamDeckMini]: {
    size: { columns: 3, rows: 2 },
    keyWidth: 80,
    keyHeight: 80,
    columnGaps: [28, 27],
    rowGaps: [28],
  },
  [DeviceType.StreamDeckXL]: {
    size: { columns: 8, rows: 4 },
    keyWidth: 96,
    keyHeight: 96,
    columnGaps: [32, 32, 32, 32, 32, 32, 32],
    rowGaps: [39, 39, 39],
  },
  [DeviceType.StreamDeckPlus]: {
    size: { columns: 4, rows: 2 },
    keyWidth: 120,
    keyHeight: 120,
    columnGaps: [99, 99, 99],
    rowGaps: [40],
  },
  [DeviceType.StreamDeckNeo]: {
    size: { columns: 4, rows: 2 },
    keyWidth: 96,
    keyHeight: 96,
    columnGaps: [32, 30, 32],
    rowGaps: [30],
  },
  [DeviceType.StreamDeckPlusXL]: {
    size: { columns: 9, rows: 4 },
    keyWidth: 112,
    keyHeight: 112,
    columnGaps: [31, 32, 31, 32, 31, 32, 31, 32],
    rowGaps: [32, 30, 32],
  },
};

function isValidSize(size: KeyGridSize): boolean {
  return (
    Number.isInteger(size.columns) &&
    Number.isInteger(size.rows) &&
    size.columns > 0 &&
    size.rows > 0
  );
}

function isValidCoordinates(
  coordinates: Coordinates | undefined,
  deviceSize: Size,
): coordinates is Coordinates {
  return (
    coordinates !== undefined &&
    Number.isInteger(coordinates.column) &&
    Number.isInteger(coordinates.row) &&
    coordinates.column >= 0 &&
    coordinates.row >= 0 &&
    coordinates.column < deviceSize.columns &&
    coordinates.row < deviceSize.rows
  );
}

function coordinateKey(coordinates: Coordinates): string {
  return `${coordinates.column},${coordinates.row}`;
}

/**
 * Find the grid origin from the connected group of matching actions that
 * contains the target key. Adjacent grids are partitioned from the group's
 * upper-left edge, so mosaics may begin at any physical device coordinate.
 */
export function findCompleteKeyGridOrigin(
  deviceSize: Size,
  target: Coordinates | undefined,
  gridSize: KeyGridSize,
  visibleCoordinates: Iterable<Coordinates | undefined>,
): Coordinates | undefined {
  if (
    !isValidSize(deviceSize) ||
    !isValidSize(gridSize) ||
    !isValidCoordinates(target, deviceSize)
  ) {
    return undefined;
  }

  const coordinatesByKey = new Map<string, Coordinates>();
  for (const coordinates of visibleCoordinates) {
    if (isValidCoordinates(coordinates, deviceSize)) {
      coordinatesByKey.set(coordinateKey(coordinates), coordinates);
    }
  }
  if (!coordinatesByKey.has(coordinateKey(target))) return undefined;

  const component: Coordinates[] = [];
  const visited = new Set<string>();
  const pending = [target];
  while (pending.length > 0) {
    const coordinates = pending.pop();
    if (!coordinates) continue;

    const key = coordinateKey(coordinates);
    if (visited.has(key)) continue;
    visited.add(key);
    component.push(coordinates);

    const neighbors = [
      { column: coordinates.column - 1, row: coordinates.row },
      { column: coordinates.column + 1, row: coordinates.row },
      { column: coordinates.column, row: coordinates.row - 1 },
      { column: coordinates.column, row: coordinates.row + 1 },
    ];
    for (const neighbor of neighbors) {
      const visibleNeighbor = coordinatesByKey.get(coordinateKey(neighbor));
      if (visibleNeighbor) pending.push(visibleNeighbor);
    }
  }

  const componentLeft = Math.min(
    ...component.map((coordinates) => coordinates.column),
  );
  const componentTop = Math.min(
    ...component.map((coordinates) => coordinates.row),
  );
  const preferredOrigin = {
    column:
      componentLeft +
      Math.floor((target.column - componentLeft) / gridSize.columns) *
        gridSize.columns,
    row:
      componentTop +
      Math.floor((target.row - componentTop) / gridSize.rows) *
        gridSize.rows,
  };

  const isCompleteGrid = (origin: Coordinates): boolean => {
    if (
      origin.column < 0 ||
      origin.row < 0 ||
      origin.column + gridSize.columns > deviceSize.columns ||
      origin.row + gridSize.rows > deviceSize.rows
    ) {
      return false;
    }

    for (let row = 0; row < gridSize.rows; row += 1) {
      for (let column = 0; column < gridSize.columns; column += 1) {
        if (
          !coordinatesByKey.has(
            coordinateKey({
              column: origin.column + column,
              row: origin.row + row,
            }),
          )
        ) {
          return false;
        }
      }
    }
    return true;
  };

  if (isCompleteGrid(preferredOrigin)) return preferredOrigin;

  const firstColumn = Math.max(0, target.column - gridSize.columns + 1);
  const lastColumn = Math.min(
    target.column,
    deviceSize.columns - gridSize.columns,
  );
  const firstRow = Math.max(0, target.row - gridSize.rows + 1);
  const lastRow = Math.min(
    target.row,
    deviceSize.rows - gridSize.rows,
  );
  for (let row = firstRow; row <= lastRow; row += 1) {
    for (let column = firstColumn; column <= lastColumn; column += 1) {
      const origin = { column, row };
      if (isCompleteGrid(origin)) return origin;
    }
  }

  return undefined;
}

function matchesDeviceSize(profile: DeviceKeyProfile, size: Size): boolean {
  return (
    profile.size.columns === size.columns && profile.size.rows === size.rows
  );
}

function zeroGaps(count: number): readonly number[] {
  return Array.from({ length: Math.max(0, count) }, () => 0);
}

function buildCacheKey(
  device: DeviceDescriptor,
  gridSize: KeyGridSize,
  originColumn: number,
  originRow: number,
  keyWidth: number,
  keyHeight: number,
  columnGaps: readonly number[],
  rowGaps: readonly number[],
): string {
  return [
    `device:${device.type}:${device.size.columns}x${device.size.rows}`,
    `grid:${gridSize.columns}x${gridSize.rows}`,
    `origin:${originColumn},${originRow}`,
    `key:${keyWidth}x${keyHeight}`,
    `gaps:${columnGaps.join(",")}/${rowGaps.join(",")}`,
  ].join(";");
}

/**
 * Resolve the physical key regions for the aligned grid containing a key.
 * Unknown and virtual devices deliberately fall back to adjacent square key
 * regions, avoiding guessed bezel measurements while remaining functional.
 */
export function resolveKeyGridLayout(
  device: DeviceDescriptor,
  coordinates: Coordinates | undefined,
  gridSize: KeyGridSize,
  origin: Coordinates,
): KeyGridLayout | undefined {
  if (
    !isValidSize(device.size) ||
    !isValidSize(gridSize) ||
    !isValidCoordinates(coordinates, device.size) ||
    !isValidCoordinates(origin, device.size)
  ) {
    return undefined;
  }

  if (
    origin.column + gridSize.columns > device.size.columns ||
    origin.row + gridSize.rows > device.size.rows ||
    coordinates.column < origin.column ||
    coordinates.row < origin.row ||
    coordinates.column >= origin.column + gridSize.columns ||
    coordinates.row >= origin.row + gridSize.rows
  ) {
    return undefined;
  }

  const deviceProfile = DEVICE_KEY_PROFILES[device.type];
  const profile =
    deviceProfile && matchesDeviceSize(deviceProfile, device.size)
      ? deviceProfile
      : undefined;
  const keyWidth = profile?.keyWidth ?? SDK_KEY_IMAGE_SIZE;
  const keyHeight = profile?.keyHeight ?? SDK_KEY_IMAGE_SIZE;
  const columnGaps = profile
    ? profile.columnGaps.slice(
        origin.column,
        origin.column + gridSize.columns - 1,
      )
    : zeroGaps(gridSize.columns - 1);
  const rowGaps = profile
    ? profile.rowGaps.slice(origin.row, origin.row + gridSize.rows - 1)
    : zeroGaps(gridSize.rows - 1);

  if (
    columnGaps.length !== gridSize.columns - 1 ||
    rowGaps.length !== gridSize.rows - 1
  ) {
    return undefined;
  }

  return {
    ...gridSize,
    cacheKey: buildCacheKey(
      device,
      gridSize,
      origin.column,
      origin.row,
      keyWidth,
      keyHeight,
      columnGaps,
      rowGaps,
    ),
    columnGaps,
    keyHeight,
    keyWidth,
    originColumn: origin.column,
    originRow: origin.row,
    outputKeyHeight: SDK_KEY_IMAGE_SIZE,
    outputKeyWidth: SDK_KEY_IMAGE_SIZE,
    rowGaps,
  };
}

/** Map physical key coordinates to a row-major tile within a layout. */
export function keyGridTileIndex(
  coordinates: Coordinates | undefined,
  layout: KeyGridLayout,
): number | undefined {
  if (!coordinates) return undefined;

  const column = coordinates.column - layout.originColumn;
  const row = coordinates.row - layout.originRow;
  if (
    !Number.isInteger(column) ||
    !Number.isInteger(row) ||
    column < 0 ||
    row < 0 ||
    column >= layout.columns ||
    row >= layout.rows
  ) {
    return undefined;
  }

  return row * layout.columns + column;
}
