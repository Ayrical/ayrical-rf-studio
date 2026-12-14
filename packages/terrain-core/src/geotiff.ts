import { sha256Hex } from "@ayrical-rf/import-core";
import { acquireTerrainProfile } from "./acquisition.js";
import { planTerrainPath, type TerrainPathPlanInput } from "./path.js";
import type { TerrainProfile, TerrainRasterSampleSource, TerrainSampleSource } from "./types.js";

/** Fits, base64 encoded, inside the CLI's existing 10 MiB JSON input bound. */
export const TERRAIN_GEOTIFF_MAX_BYTES = 7 * 1024 * 1024;
export const TERRAIN_GEOTIFF_MAX_PIXELS = 4 * 1024 * 1024;
export const TERRAIN_VERTICAL_CRS = [5703, 5773, 3855] as const;
export type TerrainVerticalCrs = (typeof TERRAIN_VERTICAL_CRS)[number];

export interface GeoTiffTerrainInput extends TerrainPathPlanInput {
  readonly id: string;
  readonly linkId: string;
  readonly bytes: Uint8Array;
  readonly datasetName: string;
  /** When these source bytes were obtained, not the elevation acquisition date. */
  readonly retrievedAt: string;
  /** Must agree with the embedded vertical CRS. No datum conversion is performed. */
  readonly expectedVerticalCrs: TerrainVerticalCrs;
  readonly expectedSha256?: string;
}

function boundedText(value: string, name: string): void {
  if (typeof value !== "string" || !value.trim() || value.length > 256)
    throw new TypeError(`${name} must be a bounded non-empty string`);
}

/**
 * Extract one base-image, single-band geographic DEM into the common profile format.
 * Sampling uses the nearest stored elevation: no smoothing, void filling, reprojection,
 * vertical datum conversion, overview selection, or mosaic precedence is implicit.
 */
export async function extractGeoTiffTerrainProfile(
  input: GeoTiffTerrainInput,
  options: { readonly now?: () => string; readonly signal?: AbortSignal } = {},
): Promise<TerrainProfile> {
  boundedText(input.id, "id");
  boundedText(input.linkId, "linkId");
  boundedText(input.datasetName, "datasetName");
  if (new Date(input.retrievedAt).toISOString() !== input.retrievedAt)
    throw new TypeError("retrievedAt must be exact UTC ISO-8601");
  if (!TERRAIN_VERTICAL_CRS.includes(input.expectedVerticalCrs))
    throw new RangeError("expectedVerticalCrs must be EPSG 5703, 5773, or 3855");
  if (
    !(input.bytes instanceof Uint8Array) ||
    input.bytes.length < 8 ||
    input.bytes.length > TERRAIN_GEOTIFF_MAX_BYTES
  )
    throw new RangeError(`GeoTIFF source must contain 8 to ${TERRAIN_GEOTIFF_MAX_BYTES} bytes`);
  options.signal?.throwIfAborted();
  const plan = planTerrainPath(input);
  // Snapshot caller-owned bytes before asynchronous parsing and hash the exact parsed bytes.
  const bytes = new Uint8Array(input.bytes);
  const sha256 = sha256Hex(bytes);
  if (input.expectedSha256 !== undefined && input.expectedSha256 !== sha256)
    throw new RangeError("GeoTIFF source checksum does not match expectedSha256");
  const { fromArrayBuffer } = await import("geotiff");
  const tiff = await fromArrayBuffer(bytes.buffer, options.signal);
  const image = await tiff.getImage(0);
  const directory = image.getFileDirectory();
  const keys = image.getGeoKeys();
  if (
    keys?.GTModelTypeGeoKey !== 2 ||
    keys.GeographicTypeGeoKey !== 4326 ||
    keys.ProjectedCSTypeGeoKey !== undefined ||
    (keys.GeogAngularUnitsGeoKey !== undefined && keys.GeogAngularUnitsGeoKey !== 9102)
  )
    throw new RangeError(
      "GeoTIFF requires geographic WGS84 (EPSG:4326) in degrees; projected, NAD83 and unknown CRS require explicit external reprojection",
    );
  // Redundant user-supplied definitions must not override the registered CRS.
  for (const key of [
    "GeogGeodeticDatumGeoKey",
    "GeogPrimeMeridianGeoKey",
    "GeogEllipsoidGeoKey",
    "GeogSemiMajorAxisGeoKey",
    "GeogSemiMinorAxisGeoKey",
    "GeogInvFlatteningGeoKey",
    "GeogPrimeMeridianLongGeoKey",
  ] as const) {
    if (keys[key] !== undefined)
      throw new RangeError(
        `GeoTIFF redundant/custom ${key} is unsupported; use the EPSG:4326 definition`,
      );
  }
  if (keys.VerticalCSTypeGeoKey !== input.expectedVerticalCrs || keys.VerticalUnitsGeoKey !== 9001)
    throw new RangeError(
      "GeoTIFF vertical CRS must match expectedVerticalCrs and explicitly declare metre units (EPSG:9001); unknown datum, feet, and datum conversions are unsupported",
    );
  if (keys.VerticalDatumGeoKey !== undefined)
    throw new RangeError(
      "GeoTIFF redundant/custom vertical datum is unsupported; use the registered vertical CRS",
    );
  const rasterType = keys.GTRasterTypeGeoKey;
  if (rasterType !== 1 && rasterType !== 2)
    throw new RangeError("GeoTIFF must explicitly declare PixelIsArea or PixelIsPoint");
  if (directory.hasTag("ModelTransformation"))
    throw new RangeError("GeoTIFF matrix/rotated georeferencing is unsupported");
  const scale = await directory.loadValue("ModelPixelScale");
  const tie = await directory.loadValue("ModelTiepoint");
  if (
    scale?.length !== 3 ||
    tie?.length !== 6 ||
    ![...scale, ...tie].every(Number.isFinite) ||
    (scale[0] as number) <= 0 ||
    (scale[1] as number) <= 0 ||
    (scale[2] as number) !== 0 ||
    (tie[2] as number) !== 0 ||
    (tie[5] as number) !== 0
  )
    throw new RangeError("GeoTIFF needs one finite 2D tiepoint and positive north-up pixel scale");
  const width = image.getWidth();
  const height = image.getHeight();
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width * height > TERRAIN_GEOTIFF_MAX_PIXELS ||
    image.getSamplesPerPixel() !== 1
  )
    throw new RangeError(
      `GeoTIFF must have one band and at most ${TERRAIN_GEOTIFF_MAX_PIXELS} pixels`,
    );
  const bits = image.getBitsPerSample();
  const format = image.getSampleFormat();
  if (
    !(format === 3
      ? [32, 64].includes(bits)
      : [1, 2].includes(format) && [8, 16, 32].includes(bits)) ||
    !Number.isSafeInteger(image.getTileWidth()) ||
    image.getTileWidth() < 1 ||
    !Number.isSafeInteger(image.getTileHeight()) ||
    image.getTileHeight() < 1 ||
    width * height * image.getBytesPerPixel() > 32 * 1024 * 1024 ||
    image.getTileWidth() * image.getTileHeight() * image.getBytesPerPixel() > 32 * 1024 * 1024
  )
    throw new RangeError("GeoTIFF sample representation or decoded block size is unsupported");
  const compression = (await directory.loadValue("Compression")) ?? 1;
  if (![1, 5, 8, 32946, 32773].includes(compression))
    throw new RangeError("GeoTIFF requires lossless raw, LZW, Deflate, or PackBits compression");
  const orientation = await directory.loadValue("Orientation");
  if (orientation !== undefined && orientation !== 1)
    throw new RangeError("GeoTIFF orientation must be top-left");
  const photometric = await directory.loadValue("PhotometricInterpretation");
  if (photometric !== 1)
    throw new RangeError("GeoTIFF must contain BlackIsZero numeric elevation samples");
  const metadata = await directory.loadValue("GDAL_METADATA");
  if (metadata !== undefined && /(?:scale|offset|unittype)/i.test(String(metadata)))
    throw new RangeError("GeoTIFF GDAL scale, offset, or unit overrides are unsupported");
  const noDataTag = await directory.loadValue("GDAL_NODATA");
  if (
    noDataTag !== undefined &&
    (typeof noDataTag !== "string" ||
      !/^(?:nan|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\0?$/i.test(noDataTag))
  )
    throw new RangeError("GeoTIFF NoData tag must encode a number or NaN");
  const noData = image.getGDALNoData();
  if (noData !== null && !Number.isFinite(noData) && !Number.isNaN(noData))
    throw new RangeError("GeoTIFF NoData must be finite or NaN");
  // GDAL_NODATA is an ASCII number, while Float32 pixels have already rounded
  // that number to their storage precision. Compare in the stored domain so a
  // fractional sentinel such as -9999.1 cannot become a plausible elevation.
  const storedNoData =
    noData === null ? null : format === 3 && bits === 32 ? Math.fround(noData) : noData;
  if (storedNoData !== null && !Number.isNaN(storedNoData) && !Number.isFinite(storedNoData))
    throw new RangeError("GeoTIFF NoData is outside its stored sample range");
  const xOrigin = (tie[3] as number) - (tie[0] as number) * (scale[0] as number);
  const yOrigin = (tie[4] as number) + (tie[1] as number) * (scale[1] as number);
  const offset = rasterType === 1 ? 0.5 : 0;
  const minLongitude = xOrigin - (rasterType === 2 ? (scale[0] as number) / 2 : 0);
  const maxLongitude = minLongitude + width * (scale[0] as number);
  const maxLatitude = yOrigin + (rasterType === 2 ? (scale[1] as number) / 2 : 0);
  const minLatitude = maxLatitude - height * (scale[1] as number);
  if (minLongitude < -180 || maxLongitude > 180 || minLatitude < -90 || maxLatitude > 90)
    throw new RangeError("GeoTIFF bounds cross the geographic limits or antimeridian");
  const baseSource: TerrainSampleSource = {
    providerId: "offline-geotiff",
    datasetName: input.datasetName,
    serviceVersion: "geotiff-profile-v1/geotiff.js-3.0.5",
    endpoint: `urn:sha256:${sha256}`,
    retrievedAt: input.retrievedAt,
    rasterId: 0,
    acquisitionDate: null,
    // Angular cells have no single metre resolution. Preserve both angular sizes below.
    resolutionMeters: null,
    responseSha256: sha256,
  };
  const elevations = await image.readRasters({
    samples: [0],
    interleave: true,
    signal: options.signal,
  });
  if (elevations.length !== width * height)
    throw new RangeError("GeoTIFF decoded sample count does not match dimensions");
  const profile = await acquireTerrainProfile(
    { id: input.id, linkId: input.linkId, plan },
    {
      id: "offline-geotiff",
      async fetchPoint(request) {
        const x = (request.position.longitude - xOrigin) / (scale[0] as number) - offset;
        const y = (yOrigin - request.position.latitude) / (scale[1] as number) - offset;
        const column = Math.floor(x + 0.5);
        const row = Math.floor(y + 0.5);
        const inside = column >= 0 && column < width && row >= 0 && row < height;
        const raster: TerrainRasterSampleSource = {
          horizontalCrs: 4326,
          verticalCrs: input.expectedVerticalCrs,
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
        if (!inside) return { elevationMeters: null, source: { ...baseSource, raster } };
        const elevation = Number(elevations[row * width + column]);
        const voidValue = !Number.isFinite(elevation) || elevation === storedNoData;
        return {
          elevationMeters: voidValue ? null : elevation,
          source: { ...baseSource, raster: { ...raster, status: voidValue ? "nodata" : "value" } },
        };
      },
    },
    { ...options, retries: 0, concurrency: 1 },
  );
  return {
    ...profile,
    diagnostics: {
      ...profile.diagnostics,
      warnings: [
        ...profile.diagnostics.warnings,
        `Elevations retain EPSG:${input.expectedVerticalCrs} in metres; no horizontal or vertical datum transformation was performed.`,
        "Nearest-neighbor grid sampling can miss obstructions between samples; this DEM is not a survey or a surface/clutter model.",
      ],
    },
  };
}
