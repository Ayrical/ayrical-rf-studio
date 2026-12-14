import { BaseClient, BaseResponse, fromCustomClient, type TypedArrayWithDimensions } from "geotiff";
import { BoundedCogPool } from "./cog-decoder.js";
import type { ProjectCogSource } from "./cog-types.js";
import type { TerrainRasterSampleSource } from "./types.js";

export type CogRangeReader = (
  offset: number,
  length: number,
  signal?: AbortSignal,
) => Promise<Uint8Array>;
export interface CogDecodeBudget {
  decodedBytes: number;
}

/** Base-image nearest-neighbor sampling only. Reader owns HTTP identity and byte limits. */
export async function openCog(
  source: ProjectCogSource,
  read: CogRangeReader,
  budget: CogDecodeBudget,
  signal?: AbortSignal,
) {
  class Client extends BaseClient {
    override async request(options: RequestInit = {}) {
      const range = new Headers(options.headers).get("range")?.match(/^bytes=(\d+)-(\d+)$/u);
      if (!range) throw new RangeError("Decoder requested an unsupported range");
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), source.byteSize - 1);
      if (start > end) throw new RangeError("COG metadata points beyond source bytes");
      const data = await read(start, end - start + 1, signal);
      if (data.byteLength !== end - start + 1) throw new RangeError("Truncated COG range");
      return new (class extends BaseResponse {
        override get status() {
          return 206;
        }
        override getHeader(name: string) {
          return name.toLowerCase() === "content-range"
            ? `bytes ${start}-${end}/${source.byteSize}`
            : "image/tiff";
        }
        override async getData() {
          return data.slice().buffer;
        }
      })();
    }
  }
  const sourceOptions = { blockSize: 16_384, cacheSize: 128, allowFullFile: false };
  const tiff = await fromCustomClient(new Client("immutable-project-blob"), sourceOptions, signal);
  const image = await tiff.getImage(0);
  const directory = image.getFileDirectory();
  const keys = image.getGeoKeys() as Record<string, number | string> | null;
  if (
    keys?.GTModelTypeGeoKey !== 2 ||
    keys.GeographicTypeGeoKey !== 4326 ||
    keys.ProjectedCSTypeGeoKey !== undefined ||
    (keys.GeogAngularUnitsGeoKey !== undefined && keys.GeogAngularUnitsGeoKey !== 9102)
  )
    throw new RangeError("COG requires geographic WGS84 degrees; reprojection is unsupported");
  // Copernicus redundantly declares exactly the WGS84 ellipsoid. Reject conflicting overrides.
  const allowedOverrides = {
    GeogSemiMajorAxisGeoKey: 6378137,
    GeogInvFlatteningGeoKey: 298.257223563,
  };
  for (const [key, value] of Object.entries(allowedOverrides))
    if (keys[key] !== undefined && keys[key] !== value)
      throw new RangeError("Conflicting WGS84 ellipsoid");
  for (const key of [
    "GeogGeodeticDatumGeoKey",
    "GeogPrimeMeridianGeoKey",
    "GeogEllipsoidGeoKey",
    "GeogSemiMinorAxisGeoKey",
    "GeogPrimeMeridianLongGeoKey",
    "VerticalDatumGeoKey",
  ])
    if (keys[key] !== undefined) throw new RangeError(`Unsupported redundant COG datum: ${key}`);
  const embeddedCrs = keys.VerticalCSTypeGeoKey;
  const embeddedUnits = keys.VerticalUnitsGeoKey;
  if (
    (source.vertical.basis === "tiff" &&
      (embeddedCrs === undefined || embeddedUnits === undefined)) ||
    (embeddedCrs !== undefined && embeddedCrs !== source.vertical.crs) ||
    (embeddedUnits !== undefined && embeddedUnits !== 9001)
  )
    throw new RangeError(
      "COG vertical metadata is absent or conflicts with the recorded datum declaration",
    );
  const rasterType = keys.GTRasterTypeGeoKey;
  if (rasterType !== 1 && rasterType !== 2)
    throw new RangeError("COG requires explicit PixelIsArea/PixelIsPoint");
  if (directory.hasTag("ModelTransformation"))
    throw new RangeError("Rotated COG georeferencing is unsupported");
  const scale = await directory.loadValue("ModelPixelScale");
  const tie = await directory.loadValue("ModelTiepoint");
  if (
    scale?.length !== 3 ||
    tie?.length !== 6 ||
    ![...scale, ...tie].every(Number.isFinite) ||
    !((scale[0] as number) > 0) ||
    !((scale[1] as number) > 0) ||
    scale[2] !== 0 ||
    tie[2] !== 0 ||
    tie[5] !== 0
  )
    throw new RangeError("COG requires a finite north-up geographic tiepoint and scale");
  const width = image.getWidth(),
    height = image.getHeight();
  const tileWidth = image.getTileWidth(),
    tileHeight = image.getTileHeight();
  if (
    ![width, height, tileWidth, tileHeight].every((n) => Number.isSafeInteger(n) && n > 0) ||
    width * height > 1_000_000_000 ||
    image.getSamplesPerPixel() !== 1
  )
    throw new RangeError("COG dimensions/band count exceed the decoder bound");
  const bits = image.getBitsPerSample(),
    format = image.getSampleFormat();
  const tileBytes = tileWidth * tileHeight * image.getBytesPerPixel();
  if (
    !(format === 3
      ? [32, 64].includes(bits)
      : [1, 2].includes(format) && [8, 16, 32].includes(bits)) ||
    tileBytes > 16 * 1024 * 1024
  )
    throw new RangeError("Unsupported COG sample representation or decoded tile size");
  const compression = (await directory.loadValue("Compression")) ?? 1;
  if (![1, 8, 32946].includes(compression))
    throw new RangeError("COG requires uncompressed or bounded Deflate compression");
  const predictor = (await directory.loadValue("Predictor")) ?? 1;
  if (![1, 2, 3].includes(predictor) || (predictor === 3 && format !== 3))
    throw new RangeError("Unsupported COG predictor");
  const orientation = await directory.loadValue("Orientation");
  if (orientation !== undefined && orientation !== 1)
    throw new RangeError("Unsupported COG orientation");
  if ((await directory.loadValue("PhotometricInterpretation")) !== 1)
    throw new RangeError("COG must contain numeric BlackIsZero samples");
  const metadata = await directory.loadValue("GDAL_METADATA");
  if (metadata !== undefined && /(?:scale|offset|unittype)/i.test(String(metadata)))
    throw new RangeError("COG scale, offset, or unit overrides are unsupported");
  const noDataTag = await directory.loadValue("GDAL_NODATA");
  if (
    noDataTag !== undefined &&
    (typeof noDataTag !== "string" ||
      !/^(?:nan|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\0?$/i.test(noDataTag))
  )
    throw new RangeError("Invalid COG NoData tag");
  const noData = image.getGDALNoData();
  if (noData !== null && !Number.isFinite(noData) && !Number.isNaN(noData))
    throw new RangeError("Invalid COG NoData value");
  const storedNoData =
    format === 3 && bits === 32 && noData !== null ? Math.fround(noData) : noData;
  if (storedNoData !== null && !Number.isNaN(storedNoData) && !Number.isFinite(storedNoData))
    throw new RangeError("COG NoData is outside its sample range");
  const xOrigin = (tie[3] as number) - (tie[0] as number) * (scale[0] as number),
    yOrigin = (tie[4] as number) + (tie[1] as number) * (scale[1] as number);
  const half = rasterType === 2 ? 0.5 : 0;
  const west = xOrigin - half * (scale[0] as number),
    north = yOrigin + half * (scale[1] as number);
  const east = west + width * (scale[0] as number),
    south = north - height * (scale[1] as number);
  // Pixel-centred global edge tiles can extend half a cell beyond +/-180 or +/-90.
  if (
    west < -180 - (scale[0] as number) ||
    east > 180 + (scale[0] as number) ||
    south < -90 - (scale[1] as number) ||
    north > 90 + (scale[1] as number)
  )
    throw new RangeError("Invalid COG geographic extent");
  const tiles = new Map<string, Promise<TypedArrayWithDimensions>>();
  return {
    bounds: { west, south, east, north },
    async sample(longitude: number, latitude: number) {
      signal?.throwIfAborted();
      const offset = rasterType === 1 ? 0.5 : 0;
      const column = Math.floor((longitude - xOrigin) / (scale[0] as number) - offset + 0.5);
      const row = Math.floor((yOrigin - latitude) / (scale[1] as number) - offset + 0.5);
      const inside = column >= 0 && column < width && row >= 0 && row < height;
      const raster: TerrainRasterSampleSource = {
        horizontalCrs: 4326,
        verticalCrs: source.vertical.crs,
        verticalUnits: "metre",
        datumPolicy: "preserve-source-no-transformation",
        resampling: "nearest-neighbor",
        rasterType: rasterType === 1 ? "pixel-is-area" : "pixel-is-point",
        pixelWidthDegrees: scale[0] as number,
        pixelHeightDegrees: scale[1] as number,
        width,
        height,
        column: inside ? column : null,
        row: inside ? row : null,
        status: inside ? "value" : "outside-coverage",
      };
      if (!inside) return { elevationMeters: null, raster };
      const tileX = Math.floor(column / tileWidth) * tileWidth,
        tileY = Math.floor(row / tileHeight) * tileHeight;
      const key = `${tileX}:${tileY}`;
      let values = tiles.get(key);
      const readWidth = Math.min(tileWidth, width - tileX),
        readHeight = Math.min(tileHeight, height - tileY);
      if (!values) {
        const tiled = directory.hasTag("TileOffsets");
        const tileIndex =
          Math.floor(row / tileHeight) * Math.ceil(width / tileWidth) +
          Math.floor(column / tileWidth);
        const byteCount = Number(
          await directory.loadValueIndexed(tiled ? "TileByteCounts" : "StripByteCounts", tileIndex),
        );
        if (!Number.isSafeInteger(byteCount) || byteCount <= 0)
          throw new RangeError("COG sparse or missing tile bytes cannot supply terrain elevations");
        budget.decodedBytes += tileBytes;
        if (budget.decodedBytes > 128 * 1024 * 1024)
          throw new RangeError("COG decoded tile budget exceeded");
        values = image.readRasters({
          samples: [0],
          interleave: true,
          window: [tileX, tileY, tileX + readWidth, tileY + readHeight],
          signal,
          pool: new BoundedCogPool(
            tiled ? tileBytes : tileWidth * readHeight * image.getBytesPerPixel(),
            signal,
          ),
        });
        tiles.set(key, values);
      }
      const data = await values;
      const elevation = Number(data[(row - tileY) * readWidth + column - tileX]);
      const missing = !Number.isFinite(elevation) || elevation === storedNoData;
      return {
        elevationMeters: missing ? null : elevation,
        raster: { ...raster, status: missing ? ("nodata" as const) : ("value" as const) },
      };
    },
    close: () => tiff.close(),
  };
}
