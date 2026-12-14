import { describe, expect, it, vi } from "vitest";
import {
  type DatasetCacheEntry,
  normalizeDatasetCacheInventory,
  normalizeDatasetDownloadSnapshot,
  reconcileUsgsTnmProductSize,
  reconcileUsgsTnmProductSizeIfReachable,
  requestForUsgsTnmProduct,
  UNRECONCILED_SIZE_WARNING,
  type UsgsTnmProduct,
  UsgsTnmProductUnavailableError,
  usgsTnmProductCacheKey,
} from "../src/index.js";

const product: UsgsTnmProduct = {
  sourceId: "USGS_13_n40w106",
  title: "USGS 1/3 arc-second n40w106",
  format: "GeoTIFF",
  downloadUrl:
    "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n40w106.tif",
  sizeBytes: 410_392_672,
  lastUpdated: "2026-07-01T00:00:00.000Z",
  boundingBox: {
    minimumLongitude: -106,
    minimumLatitude: 39,
    maximumLongitude: -105,
    maximumLatitude: 40,
  },
};

describe("shared native dataset cache contract", () => {
  it("derives the cache key only from immutable provider object facts", () => {
    const key = usgsTnmProductCacheKey(product);
    expect(
      usgsTnmProductCacheKey({
        ...product,
        title: "Corrected title",
        lastUpdated: "2026-07-14T00:00:00.000Z",
      }),
    ).toBe(key);
    expect(usgsTnmProductCacheKey({ ...product, sourceId: `${product.sourceId}-v2` })).not.toBe(
      key,
    );
  });

  /**
   * GitHub #6: TNMAccess advertised 47,210 bytes for an object the download host serves as
   * 48,340,007 bytes. The host's length must replace the provider claim everywhere at once —
   * a product reconciled on only some of the cache key, quota, progress, and length checks
   * would still fail closed somewhere and stay undownloadable.
   */
  it("carries the download host's corrected length into one consistent native request", async () => {
    const declared: UsgsTnmProduct = { ...product, sizeBytes: 47_210 };
    const probe = vi.fn(async (request: { url: string; declaredBytes: number }) => ({
      url: request.url,
      declaredBytes: request.declaredBytes,
      authoritativeBytes: 48_340_007,
      corrected: true,
      warnings: ["Provider metadata declared 47210 bytes; the host reports 48340007 bytes."],
    }));
    const reconciled = await reconcileUsgsTnmProductSize(declared, probe);
    expect(probe).toHaveBeenCalledWith({ url: declared.downloadUrl, declaredBytes: 47_210 });
    expect(reconciled).toMatchObject({
      declaredBytes: 47_210,
      authoritativeBytes: 48_340_007,
      corrected: true,
    });
    expect(reconciled.product.sizeBytes).toBe(48_340_007);

    const request = requestForUsgsTnmProduct(reconciled.product, { userInitiated: true });
    expect(request.expectedBytes).toBe(48_340_007);
    expect(request.cacheKey).toBe(usgsTnmProductCacheKey(reconciled.product));
    // The wrong provider size must not survive as a second identity for the same object.
    expect(request.cacheKey).not.toBe(usgsTnmProductCacheKey(declared));
    expect(
      normalizeDatasetDownloadSnapshot(
        {
          cacheKey: request.cacheKey,
          status: "complete",
          downloadedBytes: 48_340_007,
          expectedBytes: 48_340_007,
          sha256: "a".repeat(64),
          resumed: false,
          quotaBytes: request.quotaBytes,
          cacheUsedBytes: 48_340_007,
          warnings: [],
        },
        request,
      ).expectedBytes,
    ).toBe(48_340_007);
  });

  it("leaves an agreeing product untouched so its cache identity is stable", async () => {
    const reconciled = await reconcileUsgsTnmProductSize(product, async (request) => ({
      url: request.url,
      declaredBytes: request.declaredBytes,
      authoritativeBytes: request.declaredBytes,
      corrected: false,
      warnings: [],
    }));
    expect(reconciled.corrected).toBe(false);
    expect(reconciled.product).toEqual(product);
    expect(usgsTnmProductCacheKey(reconciled.product)).toBe(usgsTnmProductCacheKey(product));
  });

  /**
   * An unreconcilable product must name why it cannot be downloaded. A generic failure sends
   * the user back to retry a transfer that can never succeed.
   */
  it.each([
    [
      "a probe the host could not answer",
      async () => {
        throw new Error("Dataset size probe returned HTTP 503");
      },
      /HTTP 503/u,
    ],
    [
      "a measurement of some other object",
      async () => ({
        url: "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/other.tif",
        declaredBytes: 410_392_672,
        authoritativeBytes: 5,
        corrected: true,
        warnings: [],
      }),
      /different object/u,
    ],
    [
      "a length outside the supported range",
      async (request: { url: string; declaredBytes: number }) => ({
        url: request.url,
        declaredBytes: request.declaredBytes,
        authoritativeBytes: 0,
        corrected: true,
        warnings: [],
      }),
      /outside the supported/u,
    ],
    [
      "a measurement that contradicts its own correction flag",
      async (request: { url: string; declaredBytes: number }) => ({
        url: request.url,
        declaredBytes: request.declaredBytes,
        authoritativeBytes: request.declaredBytes,
        corrected: true,
        warnings: [],
      }),
      /disagreed with itself/u,
    ],
  ])("reports %s as an explicit unavailable reason", async (_name, probe, reason) => {
    const failure = await reconcileUsgsTnmProductSize(product, probe).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(UsgsTnmProductUnavailableError);
    expect((failure as UsgsTnmProductUnavailableError).reason).toMatch(reason);
    expect((failure as UsgsTnmProductUnavailableError).message).toMatch(
      /unavailable for download/u,
    );
  });

  /**
   * Read-only callers must survive an unreachable host: this is an offline-first planner, and
   * refusing to describe local cache state because a probe failed is worse than describing it
   * with the size labelled as the provider's unverified claim.
   */
  it("degrades to a labelled provider claim for read-only callers instead of throwing", async () => {
    const outcome = await reconcileUsgsTnmProductSizeIfReachable(product, async () => {
      throw new Error("Dataset request failed: could not resolve host");
    });
    expect(outcome.reconciled).toBe(false);
    if (outcome.reconciled) throw new Error("expected an unreconciled outcome");
    // The declared size passes through untouched and is never renamed authoritative.
    expect(outcome.product).toEqual(product);
    expect(outcome.declaredBytes).toBe(product.sizeBytes);
    expect(outcome).not.toHaveProperty("authoritativeBytes");
    expect(outcome.warnings).toEqual([UNRECONCILED_SIZE_WARNING]);
    expect(outcome.unavailableReason).toContain("could not resolve host");
  });

  it("still reconciles for read-only callers when the host answers", async () => {
    const outcome = await reconcileUsgsTnmProductSizeIfReachable(
      { ...product, sizeBytes: 47_210 },
      async (request) => ({
        url: request.url,
        declaredBytes: request.declaredBytes,
        authoritativeBytes: 48_340_007,
        corrected: true,
        warnings: [],
      }),
    );
    expect(outcome).toMatchObject({ reconciled: true, authoritativeBytes: 48_340_007 });
  });

  it("keeps invalid product input loud even for the degrading caller", async () => {
    const probe = vi.fn();
    await expect(
      reconcileUsgsTnmProductSizeIfReachable(
        { ...product, downloadUrl: "https://example.com/plausible.tif" },
        probe,
      ),
    ).rejects.toThrow(/staged GeoTIFF allowlist/u);
    expect(probe).not.toHaveBeenCalled();
  });

  it("refuses to probe a product outside the staged GeoTIFF allowlist", async () => {
    const probe = vi.fn();
    await expect(
      reconcileUsgsTnmProductSize(
        { ...product, downloadUrl: "https://example.com/plausible.tif" },
        probe,
      ),
    ).rejects.toThrow(/staged GeoTIFF allowlist/u);
    expect(probe).not.toHaveBeenCalled();
  });

  it("rejects a same-host GeoTIFF outside the staged elevation path", () => {
    expect(() =>
      requestForUsgsTnmProduct(
        {
          ...product,
          downloadUrl: "https://prd-tnm.s3.amazonaws.com/other/plausible.tif",
        },
        { userInitiated: false },
      ),
    ).toThrow(/staged GeoTIFF allowlist/u);
  });

  it("accepts an explicitly clamped native quota but rejects inconsistent snapshots", () => {
    const request = requestForUsgsTnmProduct(product, {
      quotaBytes: 2_000_000_000,
      userInitiated: false,
    });
    expect(
      normalizeDatasetDownloadSnapshot(
        {
          cacheKey: request.cacheKey,
          status: "missing",
          downloadedBytes: 0,
          expectedBytes: request.expectedBytes,
          resumed: false,
          quotaBytes: 1_000_000_000,
          cacheUsedBytes: 0,
          warnings: [],
        },
        request,
      ).quotaBytes,
    ).toBe(1_000_000_000);
    expect(() =>
      normalizeDatasetDownloadSnapshot(
        {
          cacheKey: request.cacheKey,
          status: "missing",
          downloadedBytes: 0,
          expectedBytes: request.expectedBytes,
          resumed: false,
          quotaBytes: request.quotaBytes + 1,
          cacheUsedBytes: 0,
          warnings: [],
        },
        request,
      ),
    ).toThrow(/effective quota/u);
  });
  /**
   * Provider facts travel with the request so a cache entry can describe itself
   * offline, but they must never influence identity. A retitled product is the
   * same bytes; if the title reached the cache key, a cosmetic provider edit
   * would silently orphan a cached file and re-download hundreds of megabytes.
   */
  it("carries product facts for description without letting them change identity", () => {
    const request = requestForUsgsTnmProduct(product, { userInitiated: true });
    expect(request.product).toEqual({
      sourceId: product.sourceId,
      title: product.title,
      boundingBox: product.boundingBox,
    });
    const retitled = requestForUsgsTnmProduct(
      { ...product, title: "Corrected title" },
      { userInitiated: true },
    );
    expect(retitled.cacheKey).toBe(request.cacheKey);
    expect(retitled.product?.title).toBe("Corrected title");
  });

  /**
   * The inventory is what a user reads before deleting cached data. An entry
   * that claimed "complete" while holding the wrong number of bytes would
   * present unusable data as ready to use, so the shape alone is not enough:
   * the reported state has to agree with the reported bytes.
   */
  it("refuses an inventory whose entry state disagrees with its bytes", () => {
    const entry: DatasetCacheEntry = {
      fileStem: "a".repeat(64),
      cacheKey: "usgs-tnm:" + "b".repeat(64),
      status: "complete",
      expectedBytes: 4096,
      actualBytes: 4096,
      recordedBytes: 4096,
      sha256: "c".repeat(64),
      url: product.downloadUrl,
      urlHost: "prd-tnm.s3.amazonaws.com",
      product: {
        sourceId: product.sourceId,
        title: product.title,
        boundingBox: product.boundingBox,
      },
      metadataSchemaVersion: 2,
      hasCompleteFile: true,
      hasPartialFile: false,
      hasMetadata: true,
      lastActivityEpochMs: 1_754_000_000_000,
      warnings: [],
    };
    const inventory = {
      cacheDirectory: "/cache",
      entries: [entry],
      cacheUsedBytes: 4096,
      freeSpaceBytes: 1_000_000,
      metadataSchemaVersion: 2,
      warnings: [],
    };
    expect(normalizeDatasetCacheInventory(inventory)).toEqual(inventory);

    // Promoted bytes that do not match the expected size are not "complete".
    expect(() =>
      normalizeDatasetCacheInventory({
        ...inventory,
        entries: [{ ...entry, actualBytes: 4095 }],
        cacheUsedBytes: 4095,
      }),
    ).toThrow(/complete entry must have promoted bytes/u);
    // "complete" with no promoted file at all.
    expect(() =>
      normalizeDatasetCacheInventory({
        ...inventory,
        entries: [{ ...entry, hasCompleteFile: false }],
      }),
    ).toThrow(/complete entry must have promoted bytes/u);
    // A partial holding more bytes than the download ever expected.
    expect(() =>
      normalizeDatasetCacheInventory({
        ...inventory,
        entries: [
          {
            ...entry,
            status: "partial",
            hasCompleteFile: false,
            hasPartialFile: true,
            expectedBytes: 10,
          },
        ],
      }),
    ).toThrow(/partial entry must have retained bytes/u);
    // The total must equal what the entries actually report.
    expect(() => normalizeDatasetCacheInventory({ ...inventory, cacheUsedBytes: 999_999 })).toThrow(
      /does not equal the bytes its entries report/u,
    );
  });

  /**
   * Entries stranded without metadata are the abandoned partials the inventory
   * exists to surface. They must survive validation undescribed rather than
   * being rejected or quietly given placeholder facts.
   */
  it("accepts an undescribed abandoned entry without inventing facts for it", () => {
    const inventory = normalizeDatasetCacheInventory({
      cacheDirectory: "/cache",
      entries: [
        {
          fileStem: "d".repeat(64),
          cacheKey: null,
          status: "abandoned",
          expectedBytes: null,
          actualBytes: 14,
          recordedBytes: null,
          sha256: null,
          url: null,
          urlHost: null,
          product: null,
          metadataSchemaVersion: null,
          hasCompleteFile: false,
          hasPartialFile: true,
          hasMetadata: false,
          lastActivityEpochMs: null,
          warnings: ["Cached bytes with no crash-recovery metadata"],
        },
      ],
      cacheUsedBytes: 14,
      freeSpaceBytes: null,
      metadataSchemaVersion: 2,
      warnings: [],
    });
    expect(inventory.entries[0]?.product).toBeNull();
    expect(inventory.entries[0]?.cacheKey).toBeNull();
    expect(inventory.entries[0]?.status).toBe("abandoned");
  });
});
