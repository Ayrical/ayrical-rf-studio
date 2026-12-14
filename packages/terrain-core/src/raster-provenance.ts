/** Keep optional raster provenance trustworthy when packages are imported or cached. */
export function assertRasterSampleSource(
  value: unknown,
  elevation: unknown,
  rangeEvidence = false,
): void {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Terrain raster provenance must be an object");
  const raster = value as Record<string, unknown>;
  if (
    raster.horizontalCrs !== 4326 ||
    ![5703, 5773, 3855].includes(raster.verticalCrs as number) ||
    raster.verticalUnits !== "metre" ||
    raster.datumPolicy !== "preserve-source-no-transformation" ||
    raster.resampling !== "nearest-neighbor" ||
    !["pixel-is-area", "pixel-is-point"].includes(raster.rasterType as string)
  )
    throw new RangeError("Terrain raster CRS, datum policy or resampling is unsupported");
  for (const key of ["pixelWidthDegrees", "pixelHeightDegrees"] as const) {
    if (
      typeof raster[key] !== "number" ||
      !Number.isFinite(raster[key]) ||
      raster[key] <= 0 ||
      raster[key] > 360
    )
      throw new RangeError(`Terrain raster ${key} must be positive finite degrees`);
  }
  for (const key of ["width", "height"] as const) {
    if (!Number.isSafeInteger(raster[key]) || (raster[key] as number) < 1)
      throw new RangeError(`Terrain raster ${key} must be a positive integer`);
  }
  if (
    (raster.width as number) * (raster.height as number) >
    (rangeEvidence ? 1_000_000_000 : 4 * 1024 * 1024)
  )
    throw new RangeError("Terrain raster dimensions exceed the extraction bound");
  if (raster.status === "outside-coverage") {
    if (raster.column !== null || raster.row !== null || elevation !== null)
      throw new RangeError(
        "Outside-coverage raster samples must have null pixel indexes and elevation",
      );
    return;
  }
  if (
    (raster.status !== "value" && raster.status !== "nodata") ||
    (raster.status === "nodata") !== (elevation === null)
  )
    throw new RangeError("Terrain raster sample status does not match elevation");
  for (const [key, bound] of [
    ["column", "width"],
    ["row", "height"],
  ] as const) {
    if (
      !Number.isSafeInteger(raster[key]) ||
      (raster[key] as number) < 0 ||
      (raster[key] as number) >= (raster[bound] as number)
    )
      throw new RangeError(`Terrain raster ${key} is outside its dimensions`);
  }
}
