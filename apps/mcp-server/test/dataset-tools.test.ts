import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatasetToolOperations, ReviewedDatasetProduct } from "../src/dataset-tools.js";
import { type ConnectionScope, MUTATING_TOOL_EFFECT_FEATURES } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { buildServerInstructions, createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-08-20T12:00:00.000Z";
const DATASET_TOOLS = [
  "acquire_terrain_profile",
  "list_datasets",
  "discover_datasets",
  "download_dataset",
  "dataset_status",
  "dataset_inventory",
  "discard_dataset",
] as const;

const product: ReviewedDatasetProduct = {
  sourceId: "USGS_13_n40w106",
  title: "USGS 1/3 arc-second n40w106",
  format: "GeoTIFF",
  downloadUrl:
    "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n40w106.tif",
  sizeBytes: 128,
  lastUpdated: "2026-07-01T00:00:00.000Z",
  boundingBox: {
    minimumLongitude: -106,
    minimumLatitude: 39,
    maximumLongitude: -105,
    maximumLatitude: 40,
  },
};

function repository() {
  return new InMemoryProjectRepository(
    createProjectLedger(
      createEmptyProject({
        projectId: "dataset-project",
        name: "Dataset contract fixture",
        createdAt: NOW,
        actorId: "fixture-owner",
      }),
    ),
  );
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "dataset-agent",
    readOnly: false,
    features: new Set(["projects", "topology", "rf", "datasets"]),
    projectRef: "dataset-project",
    ...overrides,
  };
}

function operations(downloadStatus: "available" | "native-helper-missing" = "available") {
  const operationResult = {
    cache_directory: "/managed/cache",
    policy_path: "/managed/policy.json",
    snapshot: {},
    declared_bytes: product.sizeBytes,
    source_semantics: "opaque-geotiff-bytes",
    engineering_ready: false,
    size_reconciled: true,
    size_source: "download-host",
    authoritative_bytes: product.sizeBytes,
    provider_size_corrected: false,
  };
  return {
    listDatasets: vi.fn(async () => ({
      datasets: [],
      count: 0,
      download_status: downloadStatus,
      cache_operations: ["download", "status", "discard"],
      limitation: "Cancellation is process-local.",
    })),
    acquireTerrainProfile: vi.fn(async () => {
      throw new Error("not used by this contract fixture");
    }),
    discoverDatasets: vi.fn(async () => ({
      providerId: "usgs-tnmaccess",
      serviceVersion: "v1",
      endpoint: "https://tnmaccess.nationalmap.gov/api/v1/products",
      dataset: "1/3-arc-second",
      retrievedAt: NOW,
      responseSha256: "a".repeat(64),
      totalMatches: 1,
      returnedMatches: 1,
      returnedBytes: product.sizeBytes,
      products: [product],
      warnings: [],
    })),
    downloadDataset: vi.fn(async () => operationResult),
    datasetStatus: vi.fn(async () => operationResult),
    datasetInventory: vi.fn(async () => ({
      cache_directory: "/managed/cache",
      inventory: {},
      destination_policy: "managed-application-cache",
      provider_contacted: false,
      source_semantics: "opaque-geotiff-bytes",
      engineering_ready: false,
    })),
    discardDataset: vi.fn(async () => ({
      cache_directory: "/managed/cache",
      policy_path: "/managed/policy.json",
      outcome: {},
      declared_bytes: product.sizeBytes,
      size_reconciled: true,
      size_source: "download-host",
      cache_state: "determined",
      authoritative_bytes: product.sizeBytes,
      provider_size_corrected: false,
    })),
  } satisfies DatasetToolOperations;
}

describe("MCP dataset capability boundary", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => Promise.all(cleanup.splice(0).map((close) => close())));

  async function connect(connectionScope: ConnectionScope, adapter?: DatasetToolOperations) {
    const server = createPlannerMcpServer({
      repository: repository(),
      scope: connectionScope,
      ...(adapter === undefined ? {} : { datasetOperations: adapter }),
    });
    const client = new Client({ name: "dataset-contract-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  it("omits the entire family and cannot reach an injected code path without datasets", async () => {
    const adapter = operations();
    const client = await connect(
      scope({ features: new Set(["projects", "topology", "rf"]) }),
      adapter,
    );
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(
      names.filter((name) => DATASET_TOOLS.includes(name as (typeof DATASET_TOOLS)[number])),
    ).toEqual([]);
    for (const operation of Object.values(adapter)) expect(operation).not.toHaveBeenCalled();
    expect(
      buildServerInstructions(scope({ features: new Set(["projects", "topology", "rf"]) })),
    ).toContain("no dataset egress/cache path");
  });

  it("keeps cache effects available under read-only without write-envelope fields", async () => {
    const client = await connect(scope({ readOnly: true }), operations());
    const tools = (await client.listTools()).tools.filter(({ name }) =>
      DATASET_TOOLS.includes(name as (typeof DATASET_TOOLS)[number]),
    );
    expect(tools.map(({ name }) => name).sort()).toEqual([...DATASET_TOOLS].sort());
    for (const tool of tools) {
      const properties = Object.keys(
        (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
      );
      expect(properties).not.toEqual(
        expect.arrayContaining(["expected_revision", "idempotency_key", "reason"]),
      );
      expect(tool._meta?.["rfstudio/feature"]).toBe("datasets");
      expect(tool._meta).not.toHaveProperty("rfstudio/effect-features");
      expect(tool.name in MUTATING_TOOL_EFFECT_FEATURES).toBe(false);
    }
    expect(buildServerInstructions(scope({ readOnly: true }))).toContain(
      "Dataset tools remain available",
    );
  });

  it("rejects caller-supplied downloadUrl before discovery or native operations run", async () => {
    const adapter = operations();
    const client = await connect(scope(), adapter);
    const result = await client.callTool({
      name: "download_dataset",
      arguments: { sourceId: product.sourceId, downloadUrl: "https://example.com/payload.tif" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("downloadUrl");
    expect(adapter.downloadDataset).not.toHaveBeenCalled();
  });

  it("reports a missing native helper as capability state rather than attempting a spawn", async () => {
    const adapter = operations("native-helper-missing");
    const client = await connect(scope(), adapter);
    const result = await client.callTool({ name: "list_datasets", arguments: {} });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      download_status: "native-helper-missing",
    });
    expect(adapter.downloadDataset).not.toHaveBeenCalled();
  });

  it("passes only the server-reviewed product selected by sourceId to the native adapter", async () => {
    const adapter = operations();
    const client = await connect(scope(), adapter);
    await client.callTool({
      name: "discover_datasets",
      arguments: {
        minimumLongitude: -106,
        minimumLatitude: 39,
        maximumLongitude: -105,
        maximumLatitude: 40,
        dataset: "1/3-arc-second",
      },
    });
    const result = await client.callTool({
      name: "download_dataset",
      arguments: { sourceId: product.sourceId },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(adapter.downloadDataset).toHaveBeenCalledWith({ product });
  });

  it("atomically replaces reviewed product facts on re-discovery", async () => {
    const adapter = operations();
    const client = await connect(scope(), adapter);
    const arguments_ = {
      minimumLongitude: -106,
      minimumLatitude: 39,
      maximumLongitude: -105,
      maximumLatitude: 40,
      dataset: "1/3-arc-second",
    } as const;
    expect(
      (await client.callTool({ name: "discover_datasets", arguments: arguments_ })).isError,
    ).not.toBe(true);

    const freshProduct = {
      ...product,
      title: "USGS 1/3 arc-second n40w106 refreshed",
      downloadUrl:
        "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n40w106-refreshed.tif",
      sizeBytes: 256,
      lastUpdated: "2026-08-20T00:00:00.000Z",
    };
    adapter.discoverDatasets.mockResolvedValueOnce({
      providerId: "usgs-tnmaccess",
      serviceVersion: "v1",
      endpoint: "https://tnmaccess.nationalmap.gov/api/v1/products",
      dataset: "1/3-arc-second",
      retrievedAt: NOW,
      responseSha256: "c".repeat(64),
      totalMatches: 1,
      returnedMatches: 1,
      returnedBytes: freshProduct.sizeBytes,
      products: [freshProduct],
      warnings: [],
    });
    const rediscovered = await client.callTool({
      name: "discover_datasets",
      arguments: arguments_,
    });
    expect(rediscovered.isError, JSON.stringify(rediscovered)).not.toBe(true);

    const downloaded = await client.callTool({
      name: "download_dataset",
      arguments: { sourceId: product.sourceId },
    });
    expect(downloaded.isError, JSON.stringify(downloaded)).not.toBe(true);
    expect(adapter.downloadDataset).toHaveBeenCalledWith({ product: freshProduct });
  });

  it("registers none of a discovery response when a later product is invalid", async () => {
    const adapter = operations();
    adapter.discoverDatasets.mockResolvedValueOnce({
      providerId: "usgs-tnmaccess",
      serviceVersion: "v1",
      endpoint: "https://tnmaccess.nationalmap.gov/api/v1/products",
      dataset: "1/3-arc-second",
      retrievedAt: NOW,
      responseSha256: "d".repeat(64),
      totalMatches: 2,
      returnedMatches: 2,
      returnedBytes: product.sizeBytes * 2,
      products: [product, { ...product, sourceId: "invalid-product", title: "" }],
      warnings: [],
    });
    const client = await connect(scope(), adapter);
    const discovery = await client.callTool({
      name: "discover_datasets",
      arguments: {
        minimumLongitude: -106,
        minimumLatitude: 39,
        maximumLongitude: -105,
        maximumLatitude: 40,
        dataset: "1/3-arc-second",
      },
    });
    expect(discovery.isError).toBe(true);

    const downloaded = await client.callTool({
      name: "download_dataset",
      arguments: { sourceId: product.sourceId },
    });
    expect(downloaded.isError).toBe(true);
    expect(downloaded.structuredContent).toMatchObject({ code: "not_found" });
    expect(adapter.downloadDataset).not.toHaveBeenCalled();
  });

  it("keeps the library-only stdio shape safe when no CLI adapter is injected", async () => {
    const client = await connect(scope());
    const names = (await client.listTools()).tools.map(({ name }) => name);
    expect(
      names.filter((name) => DATASET_TOOLS.includes(name as (typeof DATASET_TOOLS)[number])),
    ).toEqual([]);
    expect(buildServerInstructions(scope({ readOnly: true }), false)).not.toContain(
      "Dataset tools remain available",
    );
  });
});
