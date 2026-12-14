import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DATASET_CACHE_PROTOCOL_VERSION,
  type DatasetCacheHelperRequest,
  normalizeDatasetCacheInventory,
  normalizeDatasetDiscardOutcome,
  normalizeDatasetDownloadSnapshot,
  reconcileUsgsTnmProductSize,
  reconcileUsgsTnmProductSizeIfReachable,
  requestForUsgsTnmProduct,
  UsgsTnmProductUnavailableError,
} from "@ayrical-rf/terrain-core";
import { z } from "zod";
import { EXIT } from "./output.js";
import { CliError, type CliOptions } from "./types.js";

const MAX_HELPER_OUTPUT_BYTES = 1024 * 1024;
const identifier = "com.ayrical.rfstudio";
const helperOperationSchema = z.enum(["download", "status", "discard", "inventory", "reconcile"]);
const helperEnvelopeSchema = z.discriminatedUnion("ok", [
  z
    .object({
      schemaVersion: z.literal(DATASET_CACHE_PROTOCOL_VERSION),
      ok: z.literal(true),
      operation: helperOperationSchema,
      snapshot: z.unknown().optional(),
      outcome: z.unknown().optional(),
      inventory: z.unknown().optional(),
      reconciliation: z.unknown().optional(),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(DATASET_CACHE_PROTOCOL_VERSION),
      ok: z.literal(false),
      operation: helperOperationSchema.nullable(),
      error: z
        .object({
          code: z.enum(["validation_failed", "lock_contention", "io_error", "network_error"]),
          message: z.string().min(1).max(16_384),
          retryable: z.boolean(),
        })
        .strict(),
    })
    .strict(),
]);

const productSchema = z
  .object({
    sourceId: z.string().min(1).max(256),
    title: z.string().min(1).max(512),
    format: z.literal("GeoTIFF"),
    downloadUrl: z.string().url().max(2_048),
    sizeBytes: z.number().int().positive(),
    lastUpdated: z.string().datetime(),
    boundingBox: z
      .object({
        minimumLongitude: z.number().finite(),
        minimumLatitude: z.number().finite(),
        maximumLongitude: z.number().finite(),
        maximumLatitude: z.number().finite(),
      })
      .strict(),
  })
  .strict();

/** Published as the `dataset download`/`dataset status` input_schema. */
export const datasetProductInputSchema = z
  .object({
    product: productSchema,
    quota_bytes: z.number().int().positive().optional(),
    expected_sha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
  })
  .strict();

export function defaultDatasetCachePaths(
  environment = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): {
  cacheDirectory: string;
  policyPath: string;
} {
  const paths = platform === "win32" ? win32 : posix;
  const environmentRoot = (candidate: string | undefined, fallback: string): string =>
    candidate !== undefined && paths.isAbsolute(candidate) ? candidate : fallback;
  if (platform === "darwin") {
    return {
      cacheDirectory: paths.join(home, "Library", "Caches", identifier, "offline-datasets-v1"),
      policyPath: paths.join(
        home,
        "Library",
        "Application Support",
        identifier,
        "dataset-download-policy-v1.json",
      ),
    };
  }
  if (platform === "win32") {
    const local = environmentRoot(environment.LOCALAPPDATA, paths.join(home, "AppData", "Local"));
    return {
      cacheDirectory: paths.join(local, identifier, "offline-datasets-v1"),
      policyPath: paths.join(local, identifier, "dataset-download-policy-v1.json"),
    };
  }
  const cacheRoot = environmentRoot(environment.XDG_CACHE_HOME, paths.join(home, ".cache"));
  const configRoot = environmentRoot(environment.XDG_CONFIG_HOME, paths.join(home, ".config"));
  return {
    cacheDirectory: paths.join(cacheRoot, identifier, "offline-datasets-v1"),
    policyPath: paths.join(configRoot, identifier, "dataset-download-policy-v1.json"),
  };
}

export function datasetHelperPath(): string {
  const name =
    process.platform === "win32" ? "rfstudio-dataset-helper.exe" : "rfstudio-dataset-helper";
  return fileURLToPath(
    new URL(`../native/${process.platform}-${process.arch}/${name}`, import.meta.url),
  );
}

export function datasetHelperAvailable(): boolean {
  return existsSync(datasetHelperPath());
}

/** Each operation answers with its own result kind, so none can be read as another. */
const HELPER_RESULT_FIELD = {
  download: "snapshot",
  status: "snapshot",
  discard: "outcome",
  inventory: "inventory",
  reconcile: "reconciliation",
} as const;

export function decodeDatasetHelperResponse(
  text: string,
  operation: "download" | "status" | "discard" | "inventory" | "reconcile",
  exitCode: number | null,
): unknown {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new CliError("internal_error", "Native dataset helper returned invalid JSON", 10);
  }
  const decoded = helperEnvelopeSchema.safeParse(raw);
  if (!decoded.success) {
    throw new CliError("internal_error", "Native dataset helper returned an invalid envelope", 10);
  }
  const envelope = decoded.data;
  if (envelope.operation !== operation) {
    throw new CliError("internal_error", "Native dataset helper operation mismatch", 10);
  }
  if (exitCode === 0 && envelope.ok) {
    const field = HELPER_RESULT_FIELD[operation];
    const payload = envelope[field] as unknown;
    if (payload === undefined) {
      throw new CliError("internal_error", `Native dataset helper returned no ${field}`, 10);
    }
    return payload;
  }
  if (exitCode !== 0 && !envelope.ok) {
    const exit =
      exitCode !== null && [3, 5, 8, 9, 10].includes(exitCode) ? exitCode : EXIT.internal;
    throw new CliError(
      envelope.error.code,
      envelope.error.message,
      exit,
      undefined,
      envelope.error.retryable,
    );
  }
  throw new CliError("internal_error", "Native dataset helper exit/envelope mismatch", 10);
}

function invokeHelper(input: DatasetCacheHelperRequest): Promise<unknown> {
  const helper = datasetHelperPath();
  if (!existsSync(helper)) {
    throw new CliError(
      "io_error",
      `The native dataset helper is missing from this ${process.platform}-${process.arch} CLI package`,
      EXIT.io,
    );
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const collect = (chunks: Buffer[], chunk: Buffer, kind: "stdout" | "stderr") => {
      if (kind === "stdout") stdoutBytes += chunk.byteLength;
      else stderrBytes += chunk.byteLength;
      if (stdoutBytes > MAX_HELPER_OUTPUT_BYTES || stderrBytes > MAX_HELPER_OUTPUT_BYTES) {
        child.kill();
        reject(new CliError("internal_error", "Native dataset helper output exceeded 1 MiB", 10));
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk, "stdout"));
    child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk, "stderr"));
    child.on("error", reject);
    child.on("close", (code) => {
      const diagnostic = Buffer.concat(stderr).toString("utf8");
      const text = Buffer.concat(stdout).toString("utf8").trim();
      if (diagnostic !== "") {
        reject(new CliError("internal_error", "Native dataset helper wrote to stderr", 10));
        return;
      }
      try {
        resolvePromise(decodeDatasetHelperResponse(text, input.operation, code));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(`${JSON.stringify(input)}\n`);
  });
}

/** Product-shaped rejections are the caller's input problem, not an internal fault. */
function datasetInputError(error: unknown): unknown {
  if (error instanceof TypeError || error instanceof RangeError) {
    return new CliError("validation_failed", error.message, EXIT.validation);
  }
  return error;
}

export type DatasetHelperInvoker = (input: DatasetCacheHelperRequest) => Promise<unknown>;

/**
 * Published as the `dataset discard` input_schema.
 *
 * Deliberately narrower than the download input: the entry to delete is identified only by
 * the reviewed product, whose facts derive the cache key. A quota or expected digest would
 * not change which bytes are removed, so accepting them would publish fields that do not
 * affect the outcome. There is no raw cache-key input, which is what keeps discard from
 * becoming a delete-by-arbitrary-key surface that skips the URL allowlist.
 */
export const datasetDiscardInputSchema = z.object({ product: productSchema }).strict();

/**
 * List everything the managed cache holds.
 *
 * Read-only and provider-free: it contacts no network service, and the native side never
 * creates the cache directory, so inspecting an empty machine reports an empty inventory
 * instead of bringing a cache into existence. This is the only way to see an entry whose
 * product has fallen out of discovery, so it must never be inferred from a discovery result.
 */
export async function runDatasetInventory(
  options: CliOptions,
  /** Dependency override for boundary tests; production callers omit it. */
  helper: DatasetHelperInvoker = invokeHelper,
): Promise<Record<string, unknown>> {
  const defaults = defaultDatasetCachePaths();
  const cacheDirectory = resolve(options.cacheDirectory ?? defaults.cacheDirectory);
  const inventory = normalizeDatasetCacheInventory(
    await helper({
      schemaVersion: DATASET_CACHE_PROTOCOL_VERSION,
      operation: "inventory",
      cacheDirectory,
    }),
  );
  return {
    cache_directory: cacheDirectory,
    inventory,
    // The managed destination is not configurable; saying so is more useful than implying a
    // picker exists.
    destination_policy: "managed-application-cache",
    provider_contacted: false,
    source_semantics: "opaque-geotiff-bytes",
    engineering_ready: false,
  };
}

/**
 * Delete one reviewed product's cached bytes.
 *
 * A cache entry is addressed by its host-reconciled size (GitHub #6), so this reconciles
 * first for the same reason `download` and `status` do: the key derived from the provider's
 * declared size may not be the key the bytes were cached under. Reconciliation is
 * best-effort rather than fail-closed, because refusing to clean up a cache while offline
 * would strand disk an operator is trying to reclaim — but an unreconciled discard that
 * removes nothing is genuinely undecidable, and this reports it as such instead of letting
 * an empty removal read as "nothing was cached".
 */
export async function runDatasetDiscard(
  rawInput: unknown,
  options: CliOptions,
  /** Dependency override for boundary tests; production callers omit it. */
  helper: DatasetHelperInvoker = invokeHelper,
): Promise<Record<string, unknown>> {
  const validated = datasetDiscardInputSchema.safeParse(rawInput);
  if (!validated.success) {
    throw new CliError(
      "validation_failed",
      "dataset discard requires one exact reviewed TNM product",
      EXIT.validation,
      validated.error.issues,
    );
  }
  const parsed = validated.data;
  const defaults = defaultDatasetCachePaths();
  const cacheDirectory = resolve(options.cacheDirectory ?? defaults.cacheDirectory);
  const policyPath = resolve(options.policyPath ?? defaults.policyPath);
  if (options.dryRun) {
    // A dry run contacts nothing, so it cannot know which key the bytes are under.
    let request: ReturnType<typeof requestForUsgsTnmProduct>;
    try {
      request = requestForUsgsTnmProduct(parsed.product, { userInitiated: false });
    } catch (error) {
      throw datasetInputError(error);
    }
    return {
      dry_run: true,
      persisted: false,
      removed: false,
      network_requested: false,
      size_reconciled: false,
      declared_bytes: parsed.product.sizeBytes,
      cache_directory: cacheDirectory,
      policy_path: policyPath,
      cache_key: request.cacheKey,
      warnings: [
        "This cache key is derived from unverified TNMAccess metadata. A real run first reads the authoritative byte length from the download host, which can change which entry is addressed.",
      ],
    };
  }
  const probe = (request: { readonly url: string; readonly declaredBytes: number }) =>
    helper({
      schemaVersion: DATASET_CACHE_PROTOCOL_VERSION,
      operation: "reconcile",
      reconciliation: request,
    });
  const outcome = await reconcileUsgsTnmProductSizeIfReachable(parsed.product, probe).catch(
    (error: unknown) => {
      if (error instanceof UsgsTnmProductUnavailableError) {
        if (error.cause instanceof CliError) throw error.cause;
        throw new CliError("internal_error", error.message, EXIT.internal);
      }
      throw datasetInputError(error);
    },
  );
  let request: ReturnType<typeof requestForUsgsTnmProduct>;
  try {
    request = requestForUsgsTnmProduct(outcome.product, { userInitiated: false });
  } catch (error) {
    throw datasetInputError(error);
  }
  const discarded = normalizeDatasetDiscardOutcome(
    await helper({
      schemaVersion: DATASET_CACHE_PROTOCOL_VERSION,
      operation: "discard",
      cacheDirectory,
      policyPath,
      request,
    }),
    request,
  );
  const shared = {
    cache_directory: cacheDirectory,
    policy_path: policyPath,
    outcome: discarded,
    declared_bytes: outcome.declaredBytes,
  };
  if (!outcome.reconciled) {
    return {
      ...shared,
      size_reconciled: false,
      size_source: "provider-declared",
      reconciliation_error: outcome.unavailableReason,
      // Removing nothing under the declared-size key does not mean nothing is cached: a copy
      // may exist under a host-corrected size this run could not compute. Reporting an empty
      // removal as a clean cache would be a fabrication.
      cache_state: discarded.discarded ? "partially-determined" : "undetermined",
      limitations: [
        ...outcome.warnings,
        discarded.discarded
          ? "The bytes cached under this product's provider-declared size were removed. A separate copy cached under a host-corrected size cannot be ruled out without reaching the download host."
          : "Nothing was cached under this product's provider-declared size, so nothing was removed. A copy cached under a host-corrected size cannot be ruled out without reaching the download host, so this entry's state is undetermined.",
      ],
    };
  }
  return {
    ...shared,
    size_reconciled: true,
    size_source: "download-host",
    authoritative_bytes: outcome.authoritativeBytes,
    provider_size_corrected: outcome.corrected,
    cache_state: "determined",
    ...(outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
  };
}

export async function runDatasetOperation(
  operation: "download" | "status",
  rawInput: unknown,
  options: CliOptions,
  /** Dependency override for boundary tests; production callers omit it. */
  helper: DatasetHelperInvoker = invokeHelper,
): Promise<Record<string, unknown>> {
  const validated = datasetProductInputSchema.safeParse(rawInput);
  if (!validated.success) {
    throw new CliError(
      "validation_failed",
      "Dataset input must contain one exact reviewed TNM product",
      EXIT.validation,
      validated.error.issues,
    );
  }
  const parsed = validated.data;
  // `--read-only` is refused centrally in runCli from the command's declared
  // `mutation` flag, before any input is read.
  if (operation === "status" && options.dryRun) {
    throw new CliError("usage_error", "dataset status does not accept --dry-run", EXIT.usage);
  }
  const defaults = defaultDatasetCachePaths();
  const cacheDirectory = resolve(options.cacheDirectory ?? defaults.cacheDirectory);
  const policyPath = resolve(options.policyPath ?? defaults.policyPath);
  if (operation === "download" && options.dryRun) {
    // A dry run contacts nothing, so it cannot know the authoritative size. It publishes the
    // untrusted provider claim and says so rather than implying the request is final.
    let request: ReturnType<typeof requestForUsgsTnmProduct>;
    try {
      request = requestForUsgsTnmProduct(parsed.product, {
        userInitiated: true,
        ...(parsed.quota_bytes === undefined ? {} : { quotaBytes: parsed.quota_bytes }),
        ...(parsed.expected_sha256 === undefined ? {} : { expectedSha256: parsed.expected_sha256 }),
      });
    } catch (error) {
      throw datasetInputError(error);
    }
    return {
      dry_run: true,
      persisted: false,
      network_requested: false,
      size_reconciled: false,
      declared_bytes: parsed.product.sizeBytes,
      cache_directory: cacheDirectory,
      policy_path: policyPath,
      request,
      warnings: [
        "Sizes shown are unverified TNMAccess metadata. A real run first reads the authoritative byte length from the download host, which can change the cache key, quota reservation, and expected size.",
      ],
    };
  }
  // Reconcile before the request exists: the authoritative length becomes the cache key, the
  // quota reservation, the resume total, and the length the transfer must match exactly.
  const probe = (request: { readonly url: string; readonly declaredBytes: number }) =>
    helper({
      schemaVersion: DATASET_CACHE_PROTOCOL_VERSION,
      operation: "reconcile",
      reconciliation: request,
    });
  // `status` writes nothing, so an unreachable host degrades it to a labelled local report;
  // `download` fails closed, because bytes cannot be transferred against an unverified size.
  const outcome = await (operation === "status"
    ? reconcileUsgsTnmProductSizeIfReachable(parsed.product, probe)
    : reconcileUsgsTnmProductSize(parsed.product, probe).then(
        (value) => ({ reconciled: true, ...value }) as const,
      )
  ).catch((error: unknown) => {
    if (error instanceof UsgsTnmProductUnavailableError) {
      // A helper that answered with a typed fault already classified it; keep that code and
      // its retryability instead of flattening a transient host failure into a bad request.
      if (error.cause instanceof CliError) throw error.cause;
      throw new CliError("internal_error", error.message, EXIT.internal);
    }
    throw datasetInputError(error);
  });
  let request: ReturnType<typeof requestForUsgsTnmProduct>;
  try {
    request = requestForUsgsTnmProduct(outcome.product, {
      userInitiated: operation === "download",
      ...(parsed.quota_bytes === undefined ? {} : { quotaBytes: parsed.quota_bytes }),
      ...(parsed.expected_sha256 === undefined ? {} : { expectedSha256: parsed.expected_sha256 }),
    });
  } catch (error) {
    throw datasetInputError(error);
  }
  const helperInput: DatasetCacheHelperRequest = {
    schemaVersion: DATASET_CACHE_PROTOCOL_VERSION,
    operation,
    cacheDirectory,
    policyPath,
    request,
  };
  const snapshot = normalizeDatasetDownloadSnapshot(await helper(helperInput), request);
  const shared = {
    cache_directory: cacheDirectory,
    policy_path: policyPath,
    snapshot,
    declared_bytes: outcome.declaredBytes,
    source_semantics: "opaque-geotiff-bytes",
    engineering_ready: false,
  };
  if (!outcome.reconciled) {
    return {
      ...shared,
      size_reconciled: false,
      size_source: "provider-declared",
      reconciliation_error: outcome.unavailableReason,
      limitations: [
        ...outcome.warnings,
        // A cache entry is addressed by its reconciled size, so a miss offline is genuinely
        // undecidable. Saying which of the two it is would be a fabrication.
        ...(snapshot.status === "missing"
          ? [
              "Nothing is cached under this product's provider-declared size. A copy cached under a host-corrected size cannot be ruled out without reaching the download host, so this entry's state is undetermined.",
            ]
          : [
              "These bytes are cached under the provider-declared size, which the download host has not confirmed in this run.",
            ]),
      ],
    };
  }
  return {
    ...shared,
    size_reconciled: true,
    size_source: "download-host",
    authoritative_bytes: outcome.authoritativeBytes,
    provider_size_corrected: outcome.corrected,
    ...(outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
  };
}
