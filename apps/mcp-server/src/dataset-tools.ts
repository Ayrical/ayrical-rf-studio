import { z } from "zod/v4";
import type { PlannerContractMcpServer } from "./contract-server.js";
import type { ConnectionScope } from "./policy.js";
import { toolResult } from "./server-support.js";
import { McpServiceError } from "./service-errors.js";
import {
  acquireTerrainProfileInputSchema,
  datasetSourceInputSchema,
  discoverDatasetsInputSchema,
  downloadDatasetInputSchema,
} from "./tool-schemas.js";

const reviewedProductSchema = z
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

export type ReviewedDatasetProduct = z.infer<typeof reviewedProductSchema>;

/**
 * Implemented by the CLI host. This library owns only the MCP contracts and the in-session
 * sourceId review registry, so it never imports app code or knows how to locate/spawn the native
 * helper.
 */
export interface DatasetToolOperations {
  listDatasets(): Promise<Record<string, unknown>> | Record<string, unknown>;
  acquireTerrainProfile(
    input: z.infer<typeof acquireTerrainProfileInputSchema>,
    scope: ConnectionScope,
  ): Promise<Record<string, unknown>>;
  discoverDatasets(
    input: z.infer<typeof discoverDatasetsInputSchema>,
  ): Promise<Record<string, unknown>>;
  downloadDataset(input: {
    product: ReviewedDatasetProduct;
    quota_bytes?: number;
    expected_sha256?: string;
  }): Promise<Record<string, unknown>>;
  datasetStatus(input: { product: ReviewedDatasetProduct }): Promise<Record<string, unknown>>;
  datasetInventory(): Promise<Record<string, unknown>>;
  discardDataset(input: { product: ReviewedDatasetProduct }): Promise<Record<string, unknown>>;
}

interface RegistrationContext {
  server: PlannerContractMcpServer;
  scope: ConnectionScope;
  operations?: DatasetToolOperations;
}

export function registerDatasetTools({ server, scope, operations }: RegistrationContext): void {
  // Unavailable declarations are disabled before connection, so neither an omitted feature nor a
  // missing adapter has a path into network/cache code.
  const requireOperations = (): DatasetToolOperations => {
    if (operations === undefined) throw new Error("Dataset operations adapter is unavailable");
    return operations;
  };

  const reviewedProducts = new Map<string, ReviewedDatasetProduct>();
  const resolveProduct = (sourceId: string): ReviewedDatasetProduct => {
    const product = reviewedProducts.get(sourceId);
    if (product === undefined) {
      throw new McpServiceError(
        "not_found",
        `Dataset sourceId '${sourceId}' has not been reviewed in this session; call discover_datasets first`,
      );
    }
    return product;
  };

  server.registerTool(
    "acquire_terrain_profile",
    {
      description:
        "Acquire a checksummed terrain profile package from the fixed USGS EPQS endpoint. Site IDs resolve only within the connection's scenario scope; explicit coordinates remain accepted. Returns inline package content for analyze_terrain_package.",
      inputSchema: acquireTerrainProfileInputSchema,
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async (input) => toolResult(await requireOperations().acquireTerrainProfile(input, scope)),
  );
  server.registerTool(
    "list_datasets",
    {
      description:
        "List the versioned regional dataset registry and report native cache-helper capability without contacting a provider.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async () => toolResult(await requireOperations().listDatasets()),
  );
  server.registerTool(
    "discover_datasets",
    {
      description:
        "Discover reviewed GeoTIFF products at the fixed USGS TNMAccess endpoint. Later cache calls accept only a returned sourceId from this session.",
      inputSchema: discoverDatasetsInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async (input) => {
      const result = await requireOperations().discoverDatasets(input);
      if (!Array.isArray(result.products)) {
        throw new Error("Dataset discovery returned no product array");
      }
      // Validate the complete response before mutating session state. A later item must not leave
      // earlier products registered when the response as a whole is invalid.
      const batch = new Map<string, ReviewedDatasetProduct>();
      for (const rawProduct of result.products) {
        const product = reviewedProductSchema.parse(rawProduct);
        batch.set(product.sourceId, product);
      }
      // Re-discovery is a fresh review. Replace stale facts only after every product validated;
      // transfer-time validation independently rechecks the selected product's allowlisted target.
      for (const product of batch.values()) {
        reviewedProducts.set(product.sourceId, product);
      }
      return toolResult(result);
    },
  );
  server.registerTool(
    "download_dataset",
    {
      description:
        "Download one sourceId returned by discover_datasets through the allowlisted native helper into the managed application cache.",
      inputSchema: downloadDatasetInputSchema,
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async ({ sourceId, quota_bytes, expected_sha256 }) =>
      toolResult(
        await requireOperations().downloadDataset({
          product: resolveProduct(sourceId),
          ...(quota_bytes === undefined ? {} : { quota_bytes }),
          ...(expected_sha256 === undefined ? {} : { expected_sha256 }),
        }),
      ),
  );
  server.registerTool(
    "dataset_status",
    {
      description:
        "Inspect the managed-cache state for one sourceId returned by discover_datasets; size reconciliation may contact its allowlisted download host.",
      inputSchema: datasetSourceInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async ({ sourceId }) =>
      toolResult(await requireOperations().datasetStatus({ product: resolveProduct(sourceId) })),
  );
  server.registerTool(
    "dataset_inventory",
    {
      description:
        "List complete, partial, and abandoned managed-cache entries offline without contacting a provider.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async () => toolResult(await requireOperations().datasetInventory()),
  );
  server.registerTool(
    "discard_dataset",
    {
      description:
        "Discard cached and partial bytes for one sourceId returned by discover_datasets through the allowlisted native helper.",
      inputSchema: datasetSourceInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      availability: { supportedByServer: operations !== undefined },
    },
    async ({ sourceId }) =>
      toolResult(await requireOperations().discardDataset({ product: resolveProduct(sourceId) })),
  );
}
