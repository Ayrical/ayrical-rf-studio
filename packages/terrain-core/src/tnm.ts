import { sha256Text } from "@ayrical-rf/import-core";
import { assertWgs84Position } from "@ayrical-rf/map-core";
import type { UsgsTnmElevationDataset, UsgsTnmProduct, UsgsTnmProductDiscovery } from "./types.js";

export const USGS_TNMACCESS_PRODUCTS_ENDPOINT =
  "https://tnmaccess.nationalmap.gov/api/v1/products" as const;

const DATASET_NAMES: Record<UsgsTnmElevationDataset, string> = {
  "1-arc-second": "National Elevation Dataset (NED) 1 arc-second",
  "1/3-arc-second": "National Elevation Dataset (NED) 1/3 arc-second",
};
const DOWNLOAD_HOST = "prd-tnm.s3.amazonaws.com";
const STAGED_ELEVATION_PATH = "/StagedProducts/Elevation/";
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

type FetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Pick<Response, "ok" | "status" | "body" | "headers">>;

interface ByteStreamReadResult {
  readonly done: boolean;
  readonly value: Uint8Array | undefined;
}

function responseContentLength(headers: Pick<Headers, "get">): number | undefined {
  const raw = headers.get("content-length");
  if (raw === null) return undefined;
  if (!/^\d+$/.test(raw)) throw new TypeError("TNMAccess Content-Length is invalid");
  const bytes = Number(raw);
  if (!Number.isSafeInteger(bytes))
    throw new RangeError("TNMAccess Content-Length is outside its safety range");
  return bytes;
}

function readWithSignal(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal?: AbortSignal,
): Promise<ByteStreamReadResult> {
  if (signal === undefined) return reader.read();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const aborted = () => {
      try {
        signal.throwIfAborted();
      } catch (error) {
        reject(error);
      }
    };
    signal.addEventListener("abort", aborted, { once: true });
    reader
      .read()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", aborted));
  });
}

async function boundedResponseText(
  response: Pick<Response, "body" | "headers">,
  signal?: AbortSignal,
): Promise<string> {
  const declaredBytes = responseContentLength(response.headers);
  if (declaredBytes !== undefined && declaredBytes > MAX_RESPONSE_BYTES)
    throw new RangeError("TNMAccess response exceeds the 5 MiB safety limit");
  if (response.body === null) throw new TypeError("TNMAccess returned an empty response body");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let receivedBytes = 0;
  try {
    while (true) {
      const { done, value } = await readWithSignal(reader, signal);
      signal?.throwIfAborted();
      if (done) break;
      if (value === undefined) throw new TypeError("TNMAccess returned an invalid response stream");
      receivedBytes += value.byteLength;
      if (!Number.isSafeInteger(receivedBytes) || receivedBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel("TNMAccess response exceeded its safety limit");
        throw new RangeError("TNMAccess response exceeds the 5 MiB safety limit");
      }
      chunks.push(value);
    }
  } catch (error) {
    try {
      await reader.cancel(error);
    } catch {
      // Preserve the primary read, abort, or validation error.
    }
    throw error;
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new TypeError("TNMAccess response is not valid UTF-8");
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function boundedText(value: unknown, label: string, maximum = 2_048): string {
  if (typeof value !== "string" || !value.trim() || value.length > maximum)
    throw new TypeError(`${label} must be a bounded non-empty string`);
  return value.trim();
}

function finite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError(`${label} must be finite`);
  return value;
}

function exactTimestamp(value: unknown, label: string): string {
  const text = boundedText(value, label, 128);
  const milliseconds = Date.parse(text);
  if (!Number.isFinite(milliseconds)) throw new TypeError(`${label} must be a timestamp`);
  return new Date(milliseconds).toISOString();
}

function product(value: unknown, index: number): UsgsTnmProduct {
  const item = record(value, `TNMAccess item ${index}`);
  if (item.format !== "GeoTIFF") throw new TypeError(`TNMAccess item ${index} is not GeoTIFF`);
  const downloadUrl = new URL(boundedText(item.downloadURL, `TNMAccess item ${index} URL`));
  const path = downloadUrl.pathname.toLowerCase();
  if (
    downloadUrl.protocol !== "https:" ||
    downloadUrl.hostname !== DOWNLOAD_HOST ||
    downloadUrl.port !== "" ||
    downloadUrl.username !== "" ||
    downloadUrl.password !== "" ||
    downloadUrl.hash !== "" ||
    !downloadUrl.pathname.startsWith(STAGED_ELEVATION_PATH) ||
    !(path.endsWith(".tif") || path.endsWith(".tiff"))
  )
    throw new TypeError(`TNMAccess item ${index} has a non-allowlisted download URL`);
  const sizeBytes = finite(item.sizeInBytes, `TNMAccess item ${index} size`);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0)
    throw new RangeError(`TNMAccess item ${index} size is outside its safety range`);
  const rawBounds = record(item.boundingBox, `TNMAccess item ${index} boundingBox`);
  const minimumLongitude = finite(rawBounds.minX, `TNMAccess item ${index} minX`);
  const maximumLongitude = finite(rawBounds.maxX, `TNMAccess item ${index} maxX`);
  const minimumLatitude = finite(rawBounds.minY, `TNMAccess item ${index} minY`);
  const maximumLatitude = finite(rawBounds.maxY, `TNMAccess item ${index} maxY`);
  assertWgs84Position(
    { longitude: minimumLongitude, latitude: minimumLatitude },
    `TNMAccess item ${index} southwest bound`,
  );
  assertWgs84Position(
    { longitude: maximumLongitude, latitude: maximumLatitude },
    `TNMAccess item ${index} northeast bound`,
  );
  if (minimumLongitude >= maximumLongitude || minimumLatitude >= maximumLatitude)
    throw new RangeError(`TNMAccess item ${index} bounds are inverted`);
  return {
    sourceId: boundedText(item.sourceId, `TNMAccess item ${index} sourceId`, 256),
    title: boundedText(item.title, `TNMAccess item ${index} title`, 512),
    format: "GeoTIFF",
    downloadUrl: downloadUrl.toString(),
    sizeBytes,
    lastUpdated: exactTimestamp(item.lastUpdated, `TNMAccess item ${index} lastUpdated`),
    boundingBox: {
      minimumLongitude,
      minimumLatitude,
      maximumLongitude,
      maximumLatitude,
    },
  };
}

export async function discoverUsgsTnmElevationProducts(
  input: {
    readonly minimumLongitude: number;
    readonly minimumLatitude: number;
    readonly maximumLongitude: number;
    readonly maximumLatitude: number;
    readonly dataset: UsgsTnmElevationDataset;
    readonly maximumResults?: number;
  },
  dependencies: {
    readonly fetch: FetchLike;
    readonly now?: () => string;
    readonly signal?: AbortSignal;
  },
): Promise<UsgsTnmProductDiscovery> {
  assertWgs84Position(
    { longitude: input.minimumLongitude, latitude: input.minimumLatitude },
    "TNMAccess southwest bound",
  );
  assertWgs84Position(
    { longitude: input.maximumLongitude, latitude: input.maximumLatitude },
    "TNMAccess northeast bound",
  );
  if (
    input.minimumLongitude >= input.maximumLongitude ||
    input.minimumLatitude >= input.maximumLatitude
  )
    throw new RangeError("TNMAccess bounds must have positive width and height");
  const datasetName = DATASET_NAMES[input.dataset];
  if (!datasetName) throw new TypeError("TNMAccess dataset is unsupported");
  const maximumResults = input.maximumResults ?? 100;
  if (!Number.isSafeInteger(maximumResults) || maximumResults < 1 || maximumResults > 100)
    throw new RangeError("TNMAccess maximumResults must be between 1 and 100");

  const url = new URL(USGS_TNMACCESS_PRODUCTS_ENDPOINT);
  url.searchParams.set("datasets", datasetName);
  url.searchParams.set(
    "bbox",
    [
      input.minimumLongitude,
      input.minimumLatitude,
      input.maximumLongitude,
      input.maximumLatitude,
    ].join(","),
  );
  url.searchParams.set("prodFormats", "GeoTIFF");
  url.searchParams.set("max", String(maximumResults));
  url.searchParams.set("outputFormat", "JSON");
  const response = await dependencies.fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    ...(dependencies.signal === undefined ? {} : { signal: dependencies.signal }),
  });
  if (!response.ok) throw new Error(`TNMAccess request failed with HTTP ${response.status}`);
  const body = await boundedResponseText(response, dependencies.signal);
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new TypeError("TNMAccess returned invalid JSON");
  }
  const result = record(raw, "TNMAccess response");
  if (!Number.isSafeInteger(result.total) || (result.total as number) < 0)
    throw new TypeError("TNMAccess total is invalid");
  if (!Array.isArray(result.items) || result.items.length > maximumResults)
    throw new RangeError("TNMAccess items are outside the requested safety bound");
  const totalMatches = result.total as number;
  if (totalMatches < result.items.length)
    throw new TypeError("TNMAccess total is smaller than its returned item count");
  const discoveredProducts = result.items.map(product);
  const sourceIdentities = new Map<string, string>();
  const uniqueProducts = new Map<string, UsgsTnmProduct>();
  let duplicateRows = 0;
  for (const item of discoveredProducts) {
    const identity = JSON.stringify([item.sourceId, item.downloadUrl, item.sizeBytes]);
    const priorIdentity = sourceIdentities.get(item.sourceId);
    if (priorIdentity !== undefined && priorIdentity !== identity)
      throw new TypeError("TNMAccess reused a sourceId for conflicting byte objects");
    sourceIdentities.set(item.sourceId, identity);
    if (uniqueProducts.has(identity)) duplicateRows += 1;
    else uniqueProducts.set(identity, item);
  }
  const products = [...uniqueProducts.values()];
  const returnedBytes = products.reduce((sum, item) => {
    const next = sum + item.sizeBytes;
    if (!Number.isSafeInteger(next)) throw new RangeError("TNMAccess byte estimate overflowed");
    return next;
  }, 0);
  const retrievedAt = (dependencies.now ?? (() => new Date().toISOString()))();
  if (new Date(retrievedAt).toISOString() !== retrievedAt)
    throw new TypeError("TNMAccess retrievedAt must be exact UTC ISO-8601");
  return {
    providerId: "usgs-tnmaccess",
    serviceVersion: "v1",
    endpoint: USGS_TNMACCESS_PRODUCTS_ENDPOINT,
    dataset: input.dataset,
    retrievedAt,
    responseSha256: sha256Text(body),
    totalMatches,
    returnedMatches: products.length,
    returnedBytes,
    products,
    warnings: [
      ...(totalMatches > products.length
        ? [`Only ${products.length} of ${totalMatches} matching products are shown.`]
        : []),
      ...(duplicateRows > 0
        ? [
            `${duplicateRows} duplicate provider ${duplicateRows === 1 ? "row was" : "rows were"} collapsed by immutable byte-object identity.`,
          ]
        : []),
      "Results can include historical revisions with overlapping coverage; review title, update time, footprint, and metadata before downloading.",
      "Product byte totals exclude temporary download, decompression, indexing, and derived-cache space.",
    ],
  };
}
