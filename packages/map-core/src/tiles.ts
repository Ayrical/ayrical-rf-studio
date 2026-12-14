import { assertWgs84BoundingBox, WEB_MERCATOR_MAX_LATITUDE } from "./geometry.js";
import type { TileRange, WebMercatorTile, Wgs84BoundingBox } from "./types.js";

export const MAX_WEB_MERCATOR_ZOOM = 24;
export const DEFAULT_MAX_ENUMERATED_TILES = 100_000;
export const HARD_MAX_ENUMERATED_TILES = 5_000_000;

function assertZoom(zoom: number): void {
  if (!Number.isSafeInteger(zoom) || zoom < 0 || zoom > MAX_WEB_MERCATOR_ZOOM)
    throw new RangeError(`zoom must be a safe integer between 0 and ${MAX_WEB_MERCATOR_ZOOM}`);
}

function tileX(longitude: number, zoom: number): number {
  const count = 2 ** zoom;
  return Math.max(0, Math.min(count - 1, Math.floor(((longitude + 180) / 360) * count)));
}

function tileY(latitude: number, zoom: number): number {
  const count = 2 ** zoom;
  const clipped = Math.max(
    -WEB_MERCATOR_MAX_LATITUDE,
    Math.min(WEB_MERCATOR_MAX_LATITUDE, latitude),
  );
  const radians = (clipped * Math.PI) / 180;
  const value = ((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * count;
  return Math.max(0, Math.min(count - 1, Math.floor(value)));
}

/**
 * Returns conservative inclusive ranges. Latitude is clipped to Web Mercator's finite domain;
 * a box wholly beyond that domain is rejected.
 */
export function webMercatorTileRanges(box: Wgs84BoundingBox, zoom: number): readonly TileRange[] {
  assertWgs84BoundingBox(box);
  assertZoom(zoom);
  if (box.south >= WEB_MERCATOR_MAX_LATITUDE || box.north <= -WEB_MERCATOR_MAX_LATITUDE)
    throw new RangeError("bbox does not intersect the Web Mercator latitude domain");
  const north = Math.min(box.north, WEB_MERCATOR_MAX_LATITUDE);
  const south = Math.max(box.south, -WEB_MERCATOR_MAX_LATITUDE);
  const minY = tileY(north, zoom);
  const maxY = tileY(south, zoom);
  const longitudeRanges =
    box.west < box.east
      ? ([[box.west, box.east]] as const)
      : ([
          [box.west, 180],
          [-180, box.east],
        ] as const);
  const ranges = longitudeRanges.map(([west, east]) => ({
    z: zoom,
    minX: tileX(west, zoom),
    maxX: east === 180 ? 2 ** zoom - 1 : tileX(east, zoom),
    minY,
    maxY,
  }));
  const [first, second] = ranges;
  if (first && second && first.minX === second.minX && first.maxX === second.maxX) return [first];
  return ranges;
}

export function countWebMercatorTiles(ranges: readonly TileRange[]): number {
  let count = 0;
  for (const range of ranges) {
    assertZoom(range.z);
    const limit = 2 ** range.z;
    if (
      ![range.minX, range.maxX, range.minY, range.maxY].every(Number.isSafeInteger) ||
      range.minX < 0 ||
      range.minY < 0 ||
      range.maxX < range.minX ||
      range.maxY < range.minY ||
      range.maxX >= limit ||
      range.maxY >= limit
    )
      throw new RangeError("Invalid Web Mercator tile range");
    const rangeCount = (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1);
    if (!Number.isSafeInteger(rangeCount) || !Number.isSafeInteger(count + rangeCount))
      throw new RangeError("Tile count exceeds safe integer precision");
    count += rangeCount;
  }
  return count;
}

export function enumerateWebMercatorTiles(
  box: Wgs84BoundingBox,
  zoom: number,
  maxTiles = DEFAULT_MAX_ENUMERATED_TILES,
): readonly WebMercatorTile[] {
  if (!Number.isSafeInteger(maxTiles) || maxTiles < 1 || maxTiles > HARD_MAX_ENUMERATED_TILES)
    throw new RangeError(`maxTiles must be between 1 and ${HARD_MAX_ENUMERATED_TILES}`);
  const ranges = webMercatorTileRanges(box, zoom);
  const count = countWebMercatorTiles(ranges);
  if (count > maxTiles)
    throw new RangeError(`Tile enumeration would create ${count} entries, above cap ${maxTiles}`);
  const tiles: WebMercatorTile[] = [];
  for (const range of ranges) {
    for (let x = range.minX; x <= range.maxX; x++) {
      for (let y = range.minY; y <= range.maxY; y++) tiles.push({ z: range.z, x, y });
    }
  }
  return tiles;
}
