import { sha256Text } from "@ayrical-rf/import-core";
import type {
  TerrainElevationObservation,
  TerrainPathSampleRequest,
  TerrainPointProvider,
} from "./types.js";

export const USGS_EPQS_ENDPOINT = "https://epqs.nationalmap.gov/v1/json" as const;
export const USGS_EPQS_SERVICE_VERSION = "1.0.0" as const;

type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "text">>;

function object(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
}

function parseResponse(body: string, retrievedAt: string): TerrainElevationObservation {
  if (new Date(retrievedAt).toISOString() !== retrievedAt)
    throw new TypeError("USGS EPQS retrieval time must be exact UTC ISO-8601");
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new TypeError("USGS EPQS returned invalid JSON");
  }
  object(value, "USGS EPQS response");
  const rawElevation = value.value;
  const elevation = typeof rawElevation === "string" ? Number(rawElevation) : rawElevation;
  const rasterId = value.rasterId;
  const resolution = value.resolution;
  const attributes = value.attributes;
  object(attributes, "USGS EPQS attributes");
  const acquisitionDate = attributes.AcquisitionDate;
  const validElevation =
    typeof elevation === "number" && Number.isFinite(elevation) && elevation > -10_000;
  if (rasterId !== null && (!Number.isSafeInteger(rasterId) || (rasterId as number) < 0))
    throw new TypeError("USGS EPQS rasterId is invalid");
  if (
    resolution !== null &&
    (typeof resolution !== "number" || !Number.isFinite(resolution) || resolution <= 0)
  )
    throw new TypeError("USGS EPQS resolution is invalid");
  if (
    acquisitionDate !== null &&
    acquisitionDate !== undefined &&
    typeof acquisitionDate !== "string"
  )
    throw new TypeError("USGS EPQS acquisition date is invalid");
  if (typeof acquisitionDate === "string" && acquisitionDate.length > 128)
    throw new TypeError("USGS EPQS acquisition date exceeds the safety limit");
  return {
    elevationMeters: validElevation ? elevation : null,
    ...(validElevation ? {} : { diagnostic: "provider-void" as const }),
    source: {
      providerId: "usgs-epqs",
      datasetName: "USGS 3DEP dynamic elevation service",
      serviceVersion: USGS_EPQS_SERVICE_VERSION,
      endpoint: USGS_EPQS_ENDPOINT,
      retrievedAt,
      rasterId: typeof rasterId === "number" ? rasterId : null,
      acquisitionDate:
        typeof acquisitionDate === "string" && acquisitionDate.trim() ? acquisitionDate : null,
      resolutionMeters: typeof resolution === "number" ? resolution : null,
      responseSha256: sha256Text(body),
    },
  };
}

export function createUsgsEpqsProvider(dependencies: {
  readonly fetch: FetchLike;
  readonly now?: () => string;
}): TerrainPointProvider {
  return {
    id: "usgs-epqs",
    async fetchPoint(request: TerrainPathSampleRequest, context) {
      const url = new URL(USGS_EPQS_ENDPOINT);
      url.searchParams.set("x", String(request.position.longitude));
      url.searchParams.set("y", String(request.position.latitude));
      url.searchParams.set("wkid", "4326");
      url.searchParams.set("units", "Meters");
      url.searchParams.set("includeDate", "true");
      const response = await dependencies.fetch(url, {
        method: "GET",
        ...(context.signal ? { signal: context.signal } : {}),
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) throw new Error(`USGS EPQS request failed with HTTP ${response.status}`);
      const body = await response.text();
      if (new TextEncoder().encode(body).byteLength > 64 * 1024)
        throw new RangeError("USGS EPQS response exceeds the 64 KiB safety limit");
      const retrievedAt = (dependencies.now ?? (() => new Date().toISOString()))();
      return parseResponse(body, retrievedAt);
    },
  };
}
