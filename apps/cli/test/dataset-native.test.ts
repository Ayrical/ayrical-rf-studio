import { join } from "node:path";
import {
  type DatasetCacheHelperRequest,
  normalizeDatasetDiscardOutcome,
  requestForUsgsTnmProduct,
  usgsTnmProductCacheKey,
} from "@ayrical-rf/terrain-core";
import { describe, expect, it } from "vitest";
import { parseArguments } from "../src/arguments.js";
import {
  decodeDatasetHelperResponse,
  defaultDatasetCachePaths,
  runDatasetDiscard,
  runDatasetOperation,
} from "../src/dataset-native.js";
import { EXIT } from "../src/output.js";
import { CliError } from "../src/types.js";

const product = {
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
} as const;

describe("CLI native dataset boundary", () => {
  it("validates a download dry-run without starting native I/O", async () => {
    const cache = join("relative", "Cache Ω");
    const options = parseArguments(["--dry-run", "--cache-dir", cache]).options;
    await expect(runDatasetOperation("download", { product }, options)).resolves.toMatchObject({
      dry_run: true,
      persisted: false,
      network_requested: false,
      cache_directory: expect.stringContaining("Cache Ω"),
      request: { userInitiated: true },
    });
  });

  // `--read-only` refusal now lives in the single central gate driven by the
  // published `mutation` flag; command-contract.test.ts covers it end to end.
  it("fails closed on unknown product wrapper fields", async () => {
    const normal = parseArguments([]).options;
    await expect(
      runDatasetOperation("download", { product, unexpected: true }, normal),
    ).rejects.toMatchObject({ code: "validation_failed", exitCode: 3 });
  });

  it("classifies rejected provider URLs as input validation, not internal failures", async () => {
    const normal = parseArguments([]).options;
    await expect(
      runDatasetOperation(
        "download",
        { product: { ...product, downloadUrl: "https://example.com/unreviewed.tif" } },
        normal,
      ),
    ).rejects.toMatchObject({ code: "validation_failed", exitCode: 3, retryable: false });
  });

  /**
   * GitHub #6: the CLI must consume the same corrected contract as the desktop app, so its
   * dry run may not present the untrusted TNMAccess size as the final request.
   */
  it("marks a dry-run request as built from unreconciled provider metadata", async () => {
    const options = parseArguments(["--dry-run"]).options;
    await expect(runDatasetOperation("download", { product }, options)).resolves.toMatchObject({
      network_requested: false,
      size_reconciled: false,
      declared_bytes: product.sizeBytes,
      warnings: [expect.stringContaining("unverified TNMAccess metadata")],
    });
  });

  /**
   * The sibling CLI acquisition path must reserve, address, and validate against the same
   * corrected byte count the desktop app does. Reconciliation therefore has to happen before
   * the cache request exists, because the request carries the cache key.
   */
  it("builds the cache request from the reconciled size, not the provider claim", async () => {
    const declared = { ...product, sizeBytes: 47_210 };
    const authoritativeBytes = 48_340_007;
    const reconciledProduct = { ...declared, sizeBytes: authoritativeBytes };
    const expectedKey = usgsTnmProductCacheKey(reconciledProduct);
    const calls: DatasetCacheHelperRequest[] = [];
    const helper = async (input: DatasetCacheHelperRequest) => {
      calls.push(input);
      if (input.operation === "reconcile") {
        return {
          url: declared.downloadUrl,
          declaredBytes: 47_210,
          authoritativeBytes,
          corrected: true,
          warnings: ["The download host reports 48340007 bytes."],
        };
      }
      return {
        cacheKey: expectedKey,
        status: "complete",
        downloadedBytes: authoritativeBytes,
        expectedBytes: authoritativeBytes,
        sha256: "a".repeat(64),
        resumed: false,
        quotaBytes: 20 * 1024 ** 3,
        cacheUsedBytes: authoritativeBytes,
        warnings: [],
      };
    };

    const result = await runDatasetOperation(
      "download",
      { product: declared },
      parseArguments([]).options,
      helper,
    );

    expect(calls.map((call) => call.operation)).toEqual(["reconcile", "download"]);
    expect(calls[0]).toMatchObject({
      reconciliation: { url: declared.downloadUrl, declaredBytes: 47_210 },
    });
    expect(calls[1]).toMatchObject({
      request: { cacheKey: expectedKey, expectedBytes: authoritativeBytes },
    });
    expect(result).toMatchObject({
      size_reconciled: true,
      declared_bytes: 47_210,
      authoritative_bytes: authoritativeBytes,
      provider_size_corrected: true,
      snapshot: { expectedBytes: authoritativeBytes, downloadedBytes: authoritativeBytes },
    });
  });

  /**
   * Ayrical RF Studio is offline-first: a field engineer without a network must still be able to ask
   * what is on disk. `status` writes nothing, so an unreachable host degrades it to a local
   * report that labels the size as the provider's unverified claim.
   */
  it("reports local cache state offline without presenting a provider size as authoritative", async () => {
    const cacheKey = usgsTnmProductCacheKey(product);
    const helper = async (input: DatasetCacheHelperRequest) => {
      if (input.operation === "reconcile") {
        throw new CliError(
          "network_error",
          "Dataset request failed: could not resolve host",
          EXIT.network,
          undefined,
          true,
        );
      }
      return {
        cacheKey,
        status: "complete",
        downloadedBytes: product.sizeBytes,
        expectedBytes: product.sizeBytes,
        sha256: "a".repeat(64),
        resumed: false,
        quotaBytes: 20 * 1024 ** 3,
        cacheUsedBytes: product.sizeBytes,
        warnings: [],
      };
    };

    // Returning rather than throwing is the zero-exit path: only a CliError sets a nonzero
    // exit code, so an offline status still reports success with its limitations attached.
    const result = await runDatasetOperation(
      "status",
      { product },
      parseArguments([]).options,
      helper,
    );

    expect(result).toMatchObject({
      size_reconciled: false,
      size_source: "provider-declared",
      declared_bytes: product.sizeBytes,
      reconciliation_error: expect.stringContaining("could not resolve host"),
      snapshot: { status: "complete", downloadedBytes: product.sizeBytes },
    });
    // Never a number the host did not confirm, dressed as one it did.
    expect(result).not.toHaveProperty("authoritative_bytes");
    expect(result.limitations).toEqual([
      expect.stringContaining("unverified TNMAccess metadata"),
      expect.stringContaining("has not confirmed"),
    ]);
  });

  /**
   * A miss under the provider-declared size is genuinely undecidable offline, because the
   * cache is addressed by the reconciled size. Reporting a bare "missing" would be a guess.
   */
  it("names the undetermined case instead of reporting an offline miss as empty", async () => {
    const helper = async (input: DatasetCacheHelperRequest) => {
      if (input.operation === "reconcile") throw new Error("network unreachable");
      return {
        cacheKey: usgsTnmProductCacheKey(product),
        status: "missing",
        downloadedBytes: 0,
        expectedBytes: product.sizeBytes,
        resumed: false,
        quotaBytes: 20 * 1024 ** 3,
        cacheUsedBytes: 0,
        warnings: [],
      };
    };

    const result = await runDatasetOperation(
      "status",
      { product },
      parseArguments([]).options,
      helper,
    );

    expect(result).toMatchObject({ size_reconciled: false, snapshot: { status: "missing" } });
    expect(result.limitations).toContainEqual(expect.stringContaining("undetermined"));
  });

  /**
   * A transfer cannot degrade: an unverified length means no safe download. The helper already
   * typed the fault, so its code and retryability survive rather than collapsing into a
   * generic bad-request failure.
   */
  it("fails a download closed and keeps the typed helper fault when the host cannot be reached", async () => {
    const helper = async () => {
      throw new CliError(
        "network_error",
        "Dataset size probe returned HTTP 503",
        EXIT.network,
        undefined,
        true,
      );
    };
    await expect(
      runDatasetOperation("download", { product }, parseArguments([]).options, helper),
    ).rejects.toMatchObject({
      code: "network_error",
      exitCode: EXIT.network,
      retryable: true,
      message: expect.stringContaining("HTTP 503"),
    });
  });

  it("returns the reconciled measurement from the helper envelope", () => {
    const reconciliation = {
      url: product.downloadUrl,
      declaredBytes: 47_210,
      authoritativeBytes: 48_340_007,
      corrected: true,
      warnings: [],
    };
    expect(
      decodeDatasetHelperResponse(
        JSON.stringify({ schemaVersion: 1, ok: true, operation: "reconcile", reconciliation }),
        "reconcile",
        0,
      ),
    ).toEqual(reconciliation);
    // A helper that answers a reconcile with a cache snapshot is not answering the question.
    expect(() =>
      decodeDatasetHelperResponse(
        JSON.stringify({ schemaVersion: 1, ok: true, operation: "reconcile", snapshot: {} }),
        "reconcile",
        0,
      ),
    ).toThrowError(expect.objectContaining({ code: "internal_error", exitCode: 10 }));
  });

  it("rejects stale helper operations and preserves typed retryability", () => {
    expect(() =>
      decodeDatasetHelperResponse(
        JSON.stringify({
          schemaVersion: 1,
          ok: true,
          operation: "status",
          snapshot: {},
        }),
        "download",
        0,
      ),
    ).toThrowError(expect.objectContaining({ code: "internal_error", exitCode: 10 }));
    expect(() =>
      decodeDatasetHelperResponse(
        JSON.stringify({
          schemaVersion: 1,
          ok: false,
          operation: "download",
          error: { code: "network_error", message: "connection reset", retryable: true },
        }),
        "download",
        9,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "network_error", exitCode: 9, retryable: true }),
    );
  });

  it("ignores relative environment cache roots", () => {
    expect(
      defaultDatasetCachePaths(
        { XDG_CACHE_HOME: "workspace-cache", XDG_CONFIG_HOME: "workspace-config" },
        "linux",
        "/home/agent",
      ),
    ).toEqual({
      cacheDirectory: "/home/agent/.cache/com.ayrical.rfstudio/offline-datasets-v1",
      policyPath: "/home/agent/.config/com.ayrical.rfstudio/dataset-download-policy-v1.json",
    });
    expect(
      defaultDatasetCachePaths({ LOCALAPPDATA: "workspace-cache" }, "win32", "C:\\Users\\agent")
        .cacheDirectory,
    ).toBe("C:\\Users\\agent\\AppData\\Local\\com.ayrical.rfstudio\\offline-datasets-v1");
  });
  /**
   * Discard exists to remove bytes, so the only way it can identify an entry is the reviewed
   * product itself. Accepting a raw cache key would let a caller name any entry - including
   * one it could never have downloaded - and skip the URL allowlist that guards every other
   * cache operation.
   */
  it("identifies the entry to discard only from an allowlisted product", async () => {
    const options = parseArguments([
      "--dry-run",
      "--cache-dir",
      join("relative", "Cache \u03a9"),
    ]).options;
    const preview = await runDatasetDiscard({ product }, options);
    expect(preview).toMatchObject({
      dry_run: true,
      persisted: false,
      removed: false,
      network_requested: false,
      size_reconciled: false,
    });
    expect(preview.cache_key).toBe(usgsTnmProductCacheKey(product));

    for (const hostile of [
      { cache_key: usgsTnmProductCacheKey(product) },
      { product, cache_key: "usgs-tnm:".padEnd(73, "0") },
      { product: { ...product, downloadUrl: "https://example.com/unreviewed.tif" } },
    ]) {
      await expect(runDatasetDiscard(hostile, options)).rejects.toMatchObject({
        code: "validation_failed",
        exitCode: 3,
      });
    }
  });

  /**
   * A cache entry is addressed by its host-reconciled size (GitHub #6), so a discard that
   * skipped reconciliation would compute the key from the provider's wrong declared size and
   * delete nothing while reporting success. The bytes would stay on disk after the operator
   * was told they were gone.
   */
  it("discards the entry addressed by the host-corrected size, not the declared one", async () => {
    const declared = { ...product, sizeBytes: 47_210 };
    const authoritativeBytes = 48_340_007;
    const correctedKey = usgsTnmProductCacheKey({ ...declared, sizeBytes: authoritativeBytes });
    expect(correctedKey).not.toBe(usgsTnmProductCacheKey(declared));

    const calls: DatasetCacheHelperRequest[] = [];
    const helper = async (input: DatasetCacheHelperRequest) => {
      calls.push(input);
      if (input.operation === "reconcile") {
        return {
          url: declared.downloadUrl,
          declaredBytes: 47_210,
          authoritativeBytes,
          corrected: true,
          warnings: [],
        };
      }
      return {
        cacheKey: correctedKey,
        discarded: true,
        removedComplete: true,
        removedPartial: false,
        removedMetadata: true,
        cacheUsedBytes: 0,
      };
    };

    const result = await runDatasetDiscard(
      { product: declared },
      parseArguments([]).options,
      helper,
    );

    expect(calls.map((call) => call.operation)).toEqual(["reconcile", "discard"]);
    const discard = calls[1];
    expect(discard && "request" in discard ? discard.request.cacheKey : undefined).toBe(
      correctedKey,
    );
    expect(result).toMatchObject({
      size_reconciled: true,
      size_source: "download-host",
      authoritative_bytes: authoritativeBytes,
      provider_size_corrected: true,
      cache_state: "determined",
      declared_bytes: 47_210,
    });
  });

  /**
   * Offline, the key a discard can compute may not be the key the bytes were cached under.
   * Removing nothing is therefore genuinely undecidable, and saying "nothing was cached"
   * would let an operator believe reclaimed disk that is still occupied. Cleanup must still
   * be possible offline, so this degrades and labels rather than refusing.
   */
  it("reports an unreconciled discard that removed nothing as undetermined, not clean", async () => {
    const helper = async (input: DatasetCacheHelperRequest) => {
      if (input.operation === "reconcile") {
        throw new CliError(
          "network_error",
          "Dataset size probe failed",
          EXIT.network,
          undefined,
          true,
        );
      }
      return {
        cacheKey: usgsTnmProductCacheKey(product),
        discarded: false,
        removedComplete: false,
        removedPartial: false,
        removedMetadata: false,
        cacheUsedBytes: 0,
      };
    };

    const result = await runDatasetDiscard({ product }, parseArguments([]).options, helper);
    expect(result).toMatchObject({
      size_reconciled: false,
      size_source: "provider-declared",
      cache_state: "undetermined",
    });
    expect((result.limitations as string[]).join(" ")).toMatch(/undetermined/u);
    expect((result.outcome as { discarded: boolean }).discarded).toBe(false);

    // Having removed something offline is only partially determined: a copy under a
    // host-corrected size still cannot be ruled out.
    const removing = async (input: DatasetCacheHelperRequest) => {
      if (input.operation === "reconcile") {
        throw new CliError(
          "network_error",
          "Dataset size probe failed",
          EXIT.network,
          undefined,
          true,
        );
      }
      return {
        cacheKey: usgsTnmProductCacheKey(product),
        discarded: true,
        removedComplete: false,
        removedPartial: true,
        removedMetadata: true,
        cacheUsedBytes: 0,
      };
    };
    const partial = await runDatasetDiscard({ product }, parseArguments([]).options, removing);
    expect(partial).toMatchObject({ cache_state: "partially-determined", size_reconciled: false });
    expect((partial.limitations as string[]).join(" ")).toMatch(/cannot be ruled out/u);
  });

  /**
   * The outcome is the caller's only evidence that cached bytes are gone. A helper answering
   * about a different entry, or claiming a deletion while naming no removed file, would make
   * a caller record a deletion that did not happen.
   */
  it("refuses a discard outcome that does not match the entry it deleted", () => {
    const request = requestForUsgsTnmProduct(product, { userInitiated: false });
    const honest = {
      cacheKey: request.cacheKey,
      discarded: true,
      removedComplete: false,
      removedPartial: true,
      removedMetadata: true,
      cacheUsedBytes: 0,
    };
    expect(normalizeDatasetDiscardOutcome(honest, request)).toEqual(honest);

    expect(() =>
      normalizeDatasetDiscardOutcome({ ...honest, cacheKey: `${request.cacheKey}0` }, request),
    ).toThrowError(/cache key does not match/u);
    expect(() =>
      normalizeDatasetDiscardOutcome(
        { ...honest, removedPartial: false, removedMetadata: false },
        request,
      ),
    ).toThrowError(/does not agree with the files reported removed/u);
    expect(() =>
      normalizeDatasetDiscardOutcome(
        { ...honest, discarded: false, removedPartial: true },
        request,
      ),
    ).toThrowError(/does not agree with the files reported removed/u);
    expect(() =>
      normalizeDatasetDiscardOutcome({ ...honest, cacheUsedBytes: -1 }, request),
    ).toThrowError(/nonnegative integer/u);
  });

  /**
   * A discard reply and a download reply are different result kinds. If the decoder accepted
   * a snapshot as a discard answer, a caller would read progress fields as deletion evidence.
   */
  it("keeps discard outcomes and download snapshots from being read as each other", () => {
    expect(
      decodeDatasetHelperResponse(
        JSON.stringify({
          schemaVersion: 1,
          ok: true,
          operation: "discard",
          outcome: { discarded: true },
        }),
        "discard",
        0,
      ),
    ).toEqual({ discarded: true });
    expect(() =>
      decodeDatasetHelperResponse(
        JSON.stringify({ schemaVersion: 1, ok: true, operation: "discard", snapshot: {} }),
        "discard",
        0,
      ),
    ).toThrowError(expect.objectContaining({ code: "internal_error", exitCode: 10 }));
    // Contention while a download holds the entry stays retryable, so an orchestrator waits
    // instead of abandoning the discard.
    expect(() =>
      decodeDatasetHelperResponse(
        JSON.stringify({
          schemaVersion: 1,
          ok: false,
          operation: "discard",
          error: {
            code: "lock_contention",
            message: "Cannot discard an active dataset download",
            retryable: true,
          },
        }),
        "discard",
        5,
      ),
    ).toThrowError(
      expect.objectContaining({ code: "lock_contention", exitCode: 5, retryable: true }),
    );
  });
});
