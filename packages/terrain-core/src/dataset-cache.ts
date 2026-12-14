import { sha256Text } from "./hash.js";
import type { UsgsTnmProduct } from "./types.js";

export const DATASET_CACHE_PROTOCOL_VERSION = 1 as const;
export const DEFAULT_OFFLINE_DATASET_QUOTA_BYTES = 20 * 1024 * 1024 * 1024;
export const MAX_OFFLINE_DATASET_BYTES = 20 * 1024 * 1024 * 1024;
export const MAX_OFFLINE_DATASET_QUOTA_BYTES = 100 * 1024 * 1024 * 1024;
const USGS_TNM_DOWNLOAD_HOST = "prd-tnm.s3.amazonaws.com";
const USGS_TNM_STAGED_PATH = "/StagedProducts/Elevation/";
const CANONICAL_CACHE_KEY = /^usgs-tnm:[a-f0-9]{64}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export type DatasetDownloadStatus = "missing" | "partial" | "complete" | "cancelled";

export interface DatasetDownloadSnapshot {
  readonly cacheKey: string;
  readonly status: DatasetDownloadStatus;
  readonly downloadedBytes: number;
  readonly expectedBytes: number;
  readonly sha256?: string;
  readonly resumed: boolean;
  /** Effective native quota after persisted policy clamping. */
  readonly quotaBytes: number;
  readonly cacheUsedBytes: number;
  readonly freeSpaceBytes?: number;
  readonly warnings: readonly string[];
}

export interface NativeDatasetDownloadRequest {
  readonly cacheKey: string;
  readonly url: string;
  readonly expectedBytes: number;
  readonly expectedSha256?: string;
  readonly quotaBytes: number;
  readonly userInitiated: boolean;
  readonly product?: CachedProductFacts;
}

export interface DatasetCacheOperationHelperRequest {
  readonly schemaVersion: typeof DATASET_CACHE_PROTOCOL_VERSION;
  readonly operation: "download" | "status" | "discard";
  readonly cacheDirectory: string;
  readonly policyPath: string;
  readonly request: NativeDatasetDownloadRequest;
}

/**
 * What the native cache removed for one entry. Deleting cached bytes is not observable any
 * other way, so this is the caller's only evidence. Each removal flag names one managed file,
 * and `cacheUsedBytes` is recomputed after the deletion so a caller reclaiming disk can
 * verify the cache actually shrank.
 */
export interface DatasetDiscardOutcome {
  readonly cacheKey: string;
  readonly discarded: boolean;
  readonly removedComplete: boolean;
  readonly removedPartial: boolean;
  readonly removedMetadata: boolean;
  readonly cacheUsedBytes: number;
}

export class InvalidNativeDatasetDiscardOutcomeError extends Error {
  constructor(message: string) {
    super(`Native dataset discard returned an invalid outcome: ${message}`);
    this.name = "InvalidNativeDatasetDiscardOutcomeError";
  }
}

/**
 * Validate a native discard outcome against the request that asked for it.
 *
 * Two failures are worth failing loudly over. An outcome naming a different cache key means
 * the native side acted on an entry the caller never asked about. An outcome reporting
 * `discarded` without naming a removed file - or naming one without reporting `discarded` -
 * means the summary and the detail disagree, so a caller reclaiming disk would record a
 * deletion that did not happen.
 */
export function normalizeDatasetDiscardOutcome(
  value: unknown,
  request: NativeDatasetDownloadRequest,
): DatasetDiscardOutcome {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new InvalidNativeDatasetDiscardOutcomeError("outcome must be an object");
  const raw = value as Record<string, unknown>;
  if (raw.cacheKey !== request.cacheKey)
    throw new InvalidNativeDatasetDiscardOutcomeError("cache key does not match the request");
  const flag = (field: string): boolean => {
    if (typeof raw[field] !== "boolean")
      throw new InvalidNativeDatasetDiscardOutcomeError(`${field} must be boolean`);
    return raw[field] as boolean;
  };
  const discarded = flag("discarded");
  const removedComplete = flag("removedComplete");
  const removedPartial = flag("removedPartial");
  const removedMetadata = flag("removedMetadata");
  if (discarded !== (removedComplete || removedPartial || removedMetadata))
    throw new InvalidNativeDatasetDiscardOutcomeError(
      "discarded does not agree with the files reported removed",
    );
  if (!Number.isSafeInteger(raw.cacheUsedBytes) || (raw.cacheUsedBytes as number) < 0)
    throw new InvalidNativeDatasetDiscardOutcomeError(
      "cacheUsedBytes must be a nonnegative integer",
    );
  return {
    cacheKey: request.cacheKey,
    discarded,
    removedComplete,
    removedPartial,
    removedMetadata,
    cacheUsedBytes: raw.cacheUsedBytes as number,
  };
}

/** Reconciliation touches no cache, so it carries no cache directory, policy, or request. */
export interface DatasetSizeReconciliationHelperRequest {
  readonly schemaVersion: typeof DATASET_CACHE_PROTOCOL_VERSION;
  readonly operation: "reconcile";
  readonly reconciliation: { readonly url: string; readonly declaredBytes: number };
}

/** Inventory describes the whole cache, so it needs neither a product nor a policy. */
export interface DatasetCacheInventoryHelperRequest {
  readonly schemaVersion: typeof DATASET_CACHE_PROTOCOL_VERSION;
  readonly operation: "inventory";
  readonly cacheDirectory: string;
}

export type DatasetCacheHelperRequest =
  | DatasetCacheOperationHelperRequest
  | DatasetCacheInventoryHelperRequest
  | DatasetSizeReconciliationHelperRequest;

export type DatasetCacheEntryStatus = "complete" | "partial" | "abandoned";

/**
 * Descriptive provider facts recorded alongside cached bytes so the cache can be inventoried
 * offline. Never part of the cache key and never an authorization input: identity comes from
 * the reconciled object facts, and permission comes from the URL allowlist.
 */
export interface CachedProductFacts {
  readonly sourceId: string;
  readonly title: string;
  readonly boundingBox: {
    readonly minimumLongitude: number;
    readonly minimumLatitude: number;
    readonly maximumLongitude: number;
    readonly maximumLatitude: number;
  };
}

/**
 * One entry as the native cache reports it.
 *
 * `actualBytes` is measured from disk; `expectedBytes` and `recordedBytes` come from
 * crash-recovery metadata. They are kept separate on purpose - an entry whose measured size
 * disagrees with its recorded size is exactly the corruption an inventory exists to surface,
 * and collapsing them would hide it.
 *
 * `cacheKey` and `product` are `null` for stranded files with no readable metadata. Those
 * entries are listed, not hidden, and are honestly undescribed rather than labelled with
 * guessed provider facts.
 */
export interface DatasetCacheEntry {
  readonly fileStem: string;
  readonly cacheKey: string | null;
  readonly status: DatasetCacheEntryStatus;
  readonly expectedBytes: number | null;
  readonly actualBytes: number;
  readonly recordedBytes: number | null;
  readonly sha256: string | null;
  readonly url: string | null;
  readonly urlHost: string | null;
  readonly product: CachedProductFacts | null;
  readonly metadataSchemaVersion: number | null;
  readonly hasCompleteFile: boolean;
  readonly hasPartialFile: boolean;
  readonly hasMetadata: boolean;
  readonly lastActivityEpochMs: number | null;
  readonly warnings: readonly string[];
}

export interface DatasetCacheInventory {
  readonly cacheDirectory: string;
  readonly entries: readonly DatasetCacheEntry[];
  readonly cacheUsedBytes: number;
  readonly freeSpaceBytes: number | null;
  readonly metadataSchemaVersion: number;
  readonly warnings: readonly string[];
}

export class InvalidNativeDatasetCacheInventoryError extends Error {
  constructor(message: string) {
    super(`Native dataset cache inventory is invalid: ${message}`);
    this.name = "InvalidNativeDatasetCacheInventoryError";
  }
}

const MAX_INVENTORY_ENTRIES = 4_096;

function inventoryInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new InvalidNativeDatasetCacheInventoryError(`${label} must be a nonnegative integer`);
  return value as number;
}

function optionalInventoryInteger(value: unknown, label: string): number | null {
  return value === undefined || value === null ? null : inventoryInteger(value, label);
}

function optionalInventoryText(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length > 2_048)
    throw new InvalidNativeDatasetCacheInventoryError(`${label} must be bounded text`);
  return value;
}

function inventoryBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean")
    throw new InvalidNativeDatasetCacheInventoryError(`${label} must be boolean`);
  return value;
}

function inventoryProduct(value: unknown): CachedProductFacts | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value))
    throw new InvalidNativeDatasetCacheInventoryError("product must be an object");
  const raw = value as Record<string, unknown>;
  const box = raw.boundingBox;
  if (typeof box !== "object" || box === null || Array.isArray(box))
    throw new InvalidNativeDatasetCacheInventoryError("product bounding box must be an object");
  const bounds = box as Record<string, unknown>;
  const edge = (field: string): number => {
    if (typeof bounds[field] !== "number" || !Number.isFinite(bounds[field]))
      throw new InvalidNativeDatasetCacheInventoryError(`product ${field} must be finite`);
    return bounds[field] as number;
  };
  const sourceId = optionalInventoryText(raw.sourceId, "product sourceId");
  const title = optionalInventoryText(raw.title, "product title");
  if (sourceId === null || title === null)
    throw new InvalidNativeDatasetCacheInventoryError("product facts are incomplete");
  return {
    sourceId,
    title,
    boundingBox: {
      minimumLongitude: edge("minimumLongitude"),
      minimumLatitude: edge("minimumLatitude"),
      maximumLongitude: edge("maximumLongitude"),
      maximumLatitude: edge("maximumLatitude"),
    },
  };
}

/**
 * Validate a native cache inventory.
 *
 * The inventory is what a user reads before deleting cached data, so an entry that misreports
 * its state is the failure to prevent. Two invariants are enforced beyond shape: a `complete`
 * entry must have promoted bytes whose measured size matches what was expected, and a
 * `partial` entry must not claim more bytes on disk than the download expected. An inventory
 * that satisfied neither would let the UI show "cached" for bytes that are unusable.
 */
export function normalizeDatasetCacheInventory(value: unknown): DatasetCacheInventory {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new InvalidNativeDatasetCacheInventoryError("inventory must be an object");
  const raw = value as Record<string, unknown>;
  const cacheDirectory = optionalInventoryText(raw.cacheDirectory, "cacheDirectory");
  if (cacheDirectory === null)
    throw new InvalidNativeDatasetCacheInventoryError("cacheDirectory is required");
  if (!Array.isArray(raw.entries) || raw.entries.length > MAX_INVENTORY_ENTRIES)
    throw new InvalidNativeDatasetCacheInventoryError("entries must be a bounded array");
  if (!Array.isArray(raw.warnings) || raw.warnings.length > 64)
    throw new InvalidNativeDatasetCacheInventoryError("warnings must be a bounded array");

  const statuses: readonly DatasetCacheEntryStatus[] = ["complete", "partial", "abandoned"];
  const entries = raw.entries.map((candidate): DatasetCacheEntry => {
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate))
      throw new InvalidNativeDatasetCacheInventoryError("entry must be an object");
    const entry = candidate as Record<string, unknown>;
    const fileStem = optionalInventoryText(entry.fileStem, "fileStem");
    if (fileStem === null)
      throw new InvalidNativeDatasetCacheInventoryError("fileStem is required");
    if (!statuses.includes(entry.status as DatasetCacheEntryStatus))
      throw new InvalidNativeDatasetCacheInventoryError("entry status is unsupported");
    const status = entry.status as DatasetCacheEntryStatus;
    const actualBytes = inventoryInteger(entry.actualBytes, "actualBytes");
    const expectedBytes = optionalInventoryInteger(entry.expectedBytes, "expectedBytes");
    const hasCompleteFile = inventoryBoolean(entry.hasCompleteFile, "hasCompleteFile");
    const hasPartialFile = inventoryBoolean(entry.hasPartialFile, "hasPartialFile");
    if (status === "complete" && !(hasCompleteFile && expectedBytes === actualBytes))
      throw new InvalidNativeDatasetCacheInventoryError(
        "a complete entry must have promoted bytes matching its expected size",
      );
    if (status === "partial" && (!hasPartialFile || (expectedBytes ?? 0) < actualBytes))
      throw new InvalidNativeDatasetCacheInventoryError(
        "a partial entry must have retained bytes within its expected size",
      );
    const sha256 = optionalInventoryText(entry.sha256, "sha256");
    if (sha256 !== null && !SHA256.test(sha256))
      throw new InvalidNativeDatasetCacheInventoryError("sha256 is invalid");
    return {
      fileStem,
      cacheKey: optionalInventoryText(entry.cacheKey, "cacheKey"),
      status,
      expectedBytes,
      actualBytes,
      recordedBytes: optionalInventoryInteger(entry.recordedBytes, "recordedBytes"),
      sha256,
      url: optionalInventoryText(entry.url, "url"),
      urlHost: optionalInventoryText(entry.urlHost, "urlHost"),
      product: inventoryProduct(entry.product),
      metadataSchemaVersion: optionalInventoryInteger(
        entry.metadataSchemaVersion,
        "metadataSchemaVersion",
      ),
      hasCompleteFile,
      hasPartialFile,
      hasMetadata: inventoryBoolean(entry.hasMetadata, "hasMetadata"),
      lastActivityEpochMs: optionalInventoryInteger(
        entry.lastActivityEpochMs,
        "lastActivityEpochMs",
      ),
      warnings:
        (entry.warnings as unknown[] | undefined)?.map((warning) => {
          if (typeof warning !== "string" || warning.length > 2_048)
            throw new InvalidNativeDatasetCacheInventoryError("entry warning text is invalid");
          return warning;
        }) ?? [],
    };
  });

  const measured = entries.reduce((total, entry) => total + entry.actualBytes, 0);
  const cacheUsedBytes = inventoryInteger(raw.cacheUsedBytes, "cacheUsedBytes");
  if (cacheUsedBytes !== measured)
    throw new InvalidNativeDatasetCacheInventoryError(
      "cacheUsedBytes does not equal the bytes its entries report",
    );
  return {
    cacheDirectory,
    entries,
    cacheUsedBytes,
    freeSpaceBytes: optionalInventoryInteger(raw.freeSpaceBytes, "freeSpaceBytes"),
    metadataSchemaVersion: inventoryInteger(raw.metadataSchemaVersion, "metadataSchemaVersion"),
    warnings: raw.warnings.map((warning) => {
      if (typeof warning !== "string" || warning.length > 2_048)
        throw new InvalidNativeDatasetCacheInventoryError("warning text is invalid");
      return warning;
    }),
  };
}

export class InvalidNativeDatasetDownloadSnapshotError extends Error {
  constructor(message: string) {
    super(`Native dataset download returned an invalid snapshot: ${message}`);
    this.name = "InvalidNativeDatasetDownloadSnapshotError";
  }
}

function normalizedProductFacts(product: UsgsTnmProduct): {
  readonly sourceId: string;
  readonly downloadUrl: string;
  readonly sizeBytes: number;
} {
  const sourceId = product.sourceId.trim();
  if (!sourceId || sourceId.length > 256)
    throw new TypeError("USGS TNM product sourceId must contain 1 to 256 characters");
  if (
    !Number.isSafeInteger(product.sizeBytes) ||
    product.sizeBytes < 1 ||
    product.sizeBytes > MAX_OFFLINE_DATASET_BYTES
  )
    throw new RangeError("USGS TNM product size must be between 1 byte and 20 GiB");
  const url = new URL(product.downloadUrl);
  const path = url.pathname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.hostname !== USGS_TNM_DOWNLOAD_HOST ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hash !== "" ||
    !url.pathname.startsWith(USGS_TNM_STAGED_PATH) ||
    !(path.endsWith(".tif") || path.endsWith(".tiff"))
  )
    throw new TypeError("USGS TNM product URL is outside the staged GeoTIFF allowlist");
  return { sourceId, downloadUrl: url.toString(), sizeBytes: product.sizeBytes };
}

/**
 * Stable identity for immutable provider object facts, excluding mutable discovery metadata.
 *
 * `sizeBytes` must already be the download host's authoritative length. TNMAccess publishes
 * sizes that disagree with the object it serves (GitHub #6), so callers reconcile the product
 * with {@link reconcileUsgsTnmProductSize} before deriving this key, and every later
 * consumer — quota preflight, cache metadata, resume validation, progress, and the final
 * length check — reads that same number.
 */
export function usgsTnmProductCacheKey(product: UsgsTnmProduct): string {
  return `usgs-tnm:${sha256Text(JSON.stringify(normalizedProductFacts(product)))}`;
}

export interface UsgsTnmSizeProbeRequest {
  readonly url: string;
  readonly declaredBytes: number;
}

/**
 * Reads the authoritative object length from the allowlisted download host.
 *
 * Implementations must be the native boundary: the same fixed hostname, scheme, path, and
 * no-redirect policy the transfer uses. A renderer- or provider-supplied length is never an
 * acceptable substitute.
 */
export type UsgsTnmSizeProbe = (request: UsgsTnmSizeProbeRequest) => Promise<unknown>;

export class UsgsTnmProductUnavailableError extends Error {
  readonly reason: string;
  readonly sourceId: string;
  constructor(product: UsgsTnmProduct, reason: string, options?: { readonly cause?: unknown }) {
    super(
      `This product is unavailable for download: ${reason}. Its published size cannot be reconciled with the official download host, and Ayrical RF Studio will not accept an unverified byte count.`,
      // Retained so a caller can still classify a transport fault it already typed, rather
      // than reporting every unreconciled product as the same kind of failure.
      options,
    );
    this.name = "UsgsTnmProductUnavailableError";
    this.reason = reason;
    this.sourceId = product.sourceId;
  }
}

export interface ReconciledUsgsTnmProduct {
  /** The product with `sizeBytes` replaced by the download host's authoritative length. */
  readonly product: UsgsTnmProduct;
  /** What TNMAccess discovery claimed, retained so the correction stays visible. */
  readonly declaredBytes: number;
  readonly authoritativeBytes: number;
  readonly corrected: boolean;
  readonly warnings: readonly string[];
}

export const UNRECONCILED_SIZE_WARNING =
  "This size is unverified TNMAccess metadata, not the download host's own byte length." as const;

/**
 * A product the host could not be asked about right now. Its size is the provider's claim and
 * is never presented as authoritative; nothing may be transferred against it.
 */
export interface UnreconciledUsgsTnmProduct {
  readonly reconciled: false;
  /** The product exactly as discovery supplied it. */
  readonly product: UsgsTnmProduct;
  readonly declaredBytes: number;
  readonly unavailableReason: string;
  /** The underlying probe fault, retained so callers can keep a typed transport error. */
  readonly cause: unknown;
  readonly warnings: readonly string[];
}

export type UsgsTnmProductSizeOutcome =
  | (ReconciledUsgsTnmProduct & { readonly reconciled: true })
  | UnreconciledUsgsTnmProduct;

/**
 * Reconciles when the host is reachable and reports the shortfall when it is not.
 *
 * Read-only callers must keep working offline: this is an offline-first planner, and a
 * `status` view that refuses to describe local cache state because a network probe failed is
 * worse than one that describes it and labels the size as unverified. Callers that intend to
 * transfer bytes use {@link reconcileUsgsTnmProductSize} instead, which fails closed, because
 * no authoritative length means no safe transfer. Invalid product input still throws from
 * both: that is the caller's own error, not the host being unreachable.
 */
export async function reconcileUsgsTnmProductSizeIfReachable(
  product: UsgsTnmProduct,
  probe: UsgsTnmSizeProbe,
): Promise<UsgsTnmProductSizeOutcome> {
  try {
    return { reconciled: true, ...(await reconcileUsgsTnmProductSize(product, probe)) };
  } catch (error) {
    if (!(error instanceof UsgsTnmProductUnavailableError)) throw error;
    return {
      reconciled: false,
      product,
      declaredBytes: product.sizeBytes,
      unavailableReason: error.message,
      cause: error.cause,
      warnings: [UNRECONCILED_SIZE_WARNING],
    };
  }
}

/**
 * Replaces untrusted TNMAccess `sizeInBytes` metadata with the download host's own length.
 *
 * Trust boundary: only the allowlisted download host's `Content-Length`, read through the
 * native probe, may override discovery metadata. Everything downstream then shares one byte
 * count, and SHA-256 verification remains the final authority over the bytes themselves.
 * When the host cannot supply a usable length the product is unavailable with an explicit
 * reason instead of falling back to metadata that is known to be wrong.
 */
export async function reconcileUsgsTnmProductSize(
  product: UsgsTnmProduct,
  probe: UsgsTnmSizeProbe,
): Promise<ReconciledUsgsTnmProduct> {
  const facts = normalizedProductFacts(product);
  let raw: unknown;
  try {
    raw = await probe({ url: facts.downloadUrl, declaredBytes: facts.sizeBytes });
  } catch (error) {
    const detail =
      error instanceof Error && error.message
        ? error.message
        : typeof error === "string" && error.trim()
          ? error
          : "the size probe failed without a reason";
    throw new UsgsTnmProductUnavailableError(product, detail, { cause: error });
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    throw new UsgsTnmProductUnavailableError(product, "the size probe returned no measurement");
  const measurement = raw as Record<string, unknown>;
  if (measurement.url !== facts.downloadUrl || measurement.declaredBytes !== facts.sizeBytes)
    throw new UsgsTnmProductUnavailableError(
      product,
      "the size probe answered for a different object than the selected product",
    );
  const authoritativeBytes = measurement.authoritativeBytes;
  if (
    !Number.isSafeInteger(authoritativeBytes) ||
    (authoritativeBytes as number) < 1 ||
    (authoritativeBytes as number) > MAX_OFFLINE_DATASET_BYTES
  )
    throw new UsgsTnmProductUnavailableError(
      product,
      "the official download host reported a length outside the supported 1 byte to 20 GiB range",
    );
  const corrected = (authoritativeBytes as number) !== facts.sizeBytes;
  if (measurement.corrected !== corrected)
    throw new UsgsTnmProductUnavailableError(
      product,
      "the size probe disagreed with itself about whether provider metadata was corrected",
    );
  if (!Array.isArray(measurement.warnings) || measurement.warnings.length > 8)
    throw new UsgsTnmProductUnavailableError(
      product,
      "the size probe returned unbounded advisory text",
    );
  const warnings = measurement.warnings.map((warning) => {
    if (typeof warning !== "string" || !warning.trim() || warning.length > 2_048)
      throw new UsgsTnmProductUnavailableError(
        product,
        "the size probe returned invalid advisory text",
      );
    return warning;
  });
  return {
    product: { ...product, sizeBytes: authoritativeBytes as number },
    declaredBytes: facts.sizeBytes,
    authoritativeBytes: authoritativeBytes as number,
    corrected,
    warnings,
  };
}

export function canonicalDatasetCacheKey(value: string): string {
  const key = value.trim();
  if (!CANONICAL_CACHE_KEY.test(key))
    throw new TypeError("Dataset cache key is not a canonical USGS TNM product key");
  return key;
}

/**
 * Builds the native request for one product whose `sizeBytes` is already reconciled with the
 * download host. The reconciled count becomes the cache key, the quota reservation, the
 * progress maximum, and the length the transfer must match exactly.
 */
export function requestForUsgsTnmProduct(
  product: UsgsTnmProduct,
  options: {
    readonly expectedSha256?: string;
    readonly quotaBytes?: number;
    readonly userInitiated: boolean;
  },
): NativeDatasetDownloadRequest {
  const productFacts = normalizedProductFacts(product);
  if (options.expectedSha256 !== undefined && !SHA256.test(options.expectedSha256))
    throw new TypeError("Expected dataset SHA-256 must be lowercase hexadecimal");
  const quotaBytes = options.quotaBytes ?? DEFAULT_OFFLINE_DATASET_QUOTA_BYTES;
  if (
    !Number.isSafeInteger(quotaBytes) ||
    quotaBytes < productFacts.sizeBytes ||
    quotaBytes > MAX_OFFLINE_DATASET_QUOTA_BYTES
  )
    throw new RangeError("Dataset quota must cover the product and cannot exceed 100 GiB");
  return {
    cacheKey: usgsTnmProductCacheKey(product),
    url: productFacts.downloadUrl,
    expectedBytes: productFacts.sizeBytes,
    ...(options.expectedSha256 === undefined ? {} : { expectedSha256: options.expectedSha256 }),
    quotaBytes,
    userInitiated: options.userInitiated,
    // Carried so the native cache can describe this entry later without re-querying USGS.
    // Excluded from the cache key on purpose: a retitled product is the same bytes and must
    // not become a second cache entry.
    product: {
      sourceId: productFacts.sourceId,
      title: product.title,
      boundingBox: {
        minimumLongitude: product.boundingBox.minimumLongitude,
        minimumLatitude: product.boundingBox.minimumLatitude,
        maximumLongitude: product.boundingBox.maximumLongitude,
        maximumLatitude: product.boundingBox.maximumLatitude,
      },
    },
  };
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new InvalidNativeDatasetDownloadSnapshotError("snapshot must be an object");
  return value as Record<string, unknown>;
}

function safeNonnegativeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new InvalidNativeDatasetDownloadSnapshotError(`${label} must be a nonnegative integer`);
  return value as number;
}

export function normalizeDatasetDownloadSnapshot(
  value: unknown,
  request: NativeDatasetDownloadRequest,
): DatasetDownloadSnapshot {
  const raw = record(value);
  if (raw.cacheKey !== request.cacheKey)
    throw new InvalidNativeDatasetDownloadSnapshotError("cache key does not match the request");
  const statuses: readonly DatasetDownloadStatus[] = [
    "missing",
    "partial",
    "complete",
    "cancelled",
  ];
  if (!statuses.includes(raw.status as DatasetDownloadStatus))
    throw new InvalidNativeDatasetDownloadSnapshotError("status is unsupported");
  const status = raw.status as DatasetDownloadStatus;
  const downloadedBytes = safeNonnegativeInteger(raw.downloadedBytes, "downloadedBytes");
  const expectedBytes = safeNonnegativeInteger(raw.expectedBytes, "expectedBytes");
  const quotaBytes = safeNonnegativeInteger(raw.quotaBytes, "quotaBytes");
  const cacheUsedBytes = safeNonnegativeInteger(raw.cacheUsedBytes, "cacheUsedBytes");
  if (expectedBytes !== request.expectedBytes || quotaBytes > request.quotaBytes)
    throw new InvalidNativeDatasetDownloadSnapshotError(
      "expected size or effective quota does not match the request",
    );
  if (downloadedBytes > expectedBytes)
    throw new InvalidNativeDatasetDownloadSnapshotError("downloaded bytes exceed expected bytes");
  if (status === "missing" && downloadedBytes !== 0)
    throw new InvalidNativeDatasetDownloadSnapshotError("missing snapshot contains bytes");
  if (status === "complete" && downloadedBytes !== expectedBytes)
    throw new InvalidNativeDatasetDownloadSnapshotError("complete snapshot is not complete");
  if (typeof raw.resumed !== "boolean")
    throw new InvalidNativeDatasetDownloadSnapshotError("resumed must be boolean");
  const sha256 = raw.sha256;
  if (
    sha256 !== undefined &&
    sha256 !== null &&
    (typeof sha256 !== "string" || !SHA256.test(sha256))
  )
    throw new InvalidNativeDatasetDownloadSnapshotError("sha256 is invalid");
  if (status === "complete" && (typeof sha256 !== "string" || !SHA256.test(sha256)))
    throw new InvalidNativeDatasetDownloadSnapshotError("complete snapshot has no verified digest");
  const freeSpaceBytes = raw.freeSpaceBytes;
  if (freeSpaceBytes !== undefined && freeSpaceBytes !== null)
    safeNonnegativeInteger(freeSpaceBytes, "freeSpaceBytes");
  if (!Array.isArray(raw.warnings) || raw.warnings.length > 64)
    throw new InvalidNativeDatasetDownloadSnapshotError("warnings must be a bounded array");
  const warnings = raw.warnings.map((warning) => {
    if (typeof warning !== "string" || warning.length > 2_048)
      throw new InvalidNativeDatasetDownloadSnapshotError("warning text is invalid");
    return warning;
  });
  return {
    cacheKey: request.cacheKey,
    status,
    downloadedBytes,
    expectedBytes,
    ...(typeof sha256 === "string" ? { sha256 } : {}),
    resumed: raw.resumed,
    quotaBytes,
    cacheUsedBytes,
    ...(typeof freeSpaceBytes === "number" ? { freeSpaceBytes } : {}),
    warnings,
  };
}
