import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import {
  type DatasetCacheHelperRequest,
  parseTerrainProfilePackage,
  USGS_EPQS_ENDPOINT,
  USGS_TNMACCESS_PRODUCTS_ENDPOINT,
} from "@ayrical-rf/terrain-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArguments } from "../../cli/src/arguments.js";
import { runDatasetOperation } from "../../cli/src/dataset-native.js";
import {
  acquireTerrainProfileContent,
  createDatasetToolOperations,
  discoverDatasets,
} from "../../cli/src/runner.js";
import { CliError } from "../../cli/src/types.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { mapToolError } from "../src/tool-errors.js";

const NOW = "2026-08-20T12:00:00.000Z";
const product = {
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
} as const;

const discoveryInput = {
  minimumLongitude: -106,
  minimumLatitude: 39,
  maximumLongitude: -105,
  maximumLatitude: 40,
  dataset: "1/3-arc-second" as const,
  maximumResults: 1,
};
const terrainInput = {
  from: { latitude: 35, longitude: -97 },
  to: { latitude: 35.0001, longitude: -97 },
  link_id: "fixture-link",
  target_spacing_m: 10,
  max_samples: 4,
};

describe("CLI-hosted MCP dataset parity", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    await Promise.all(cleanup.splice(0).map((close) => close()));
  });

  it("reports a source checkout without a helper before any spawn-capable operation", async () => {
    const helper = vi.fn(async () => {
      throw new Error("helper must not be invoked while listing capability");
    });
    const adapter = createDatasetToolOperations(parseArguments([]).options, {
      helper,
      helperAvailable: false,
    });
    expect(await adapter.listDatasets()).toMatchObject({
      download_status: "native-helper-missing",
    });
    expect(helper).not.toHaveBeenCalled();
  });

  it("maps CLI zod details into MCP field_issues", () => {
    const error = new CliError("validation_failed", "Dataset input was invalid", 3, [
      { path: ["product", "sizeBytes"], message: "Expected a positive integer" },
    ]);
    expect(mapToolError(error)).toMatchObject({
      code: "validation_failed",
      field_issues: [{ path: "product.sizeBytes", message: "Expected a positive integer" }],
    });
  });

  it("acquires, discovers, downloads, and analyzes with fixtures and matches CLI results", async () => {
    const tnmBody = JSON.stringify({
      total: 1,
      items: [
        {
          sourceId: product.sourceId,
          title: product.title,
          format: "GeoTIFF",
          downloadURL: product.downloadUrl,
          sizeInBytes: product.sizeBytes,
          lastUpdated: product.lastUpdated,
          boundingBox: { minX: -106, minY: 39, maxX: -105, maxY: 40 },
        },
      ],
    });
    const networkFetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.startsWith(USGS_EPQS_ENDPOINT)) {
        return new Response(
          JSON.stringify({
            value: 312.5,
            rasterId: 1,
            resolution: 10,
            attributes: { AcquisitionDate: "2025" },
          }),
          { status: 200 },
        );
      }
      if (url.startsWith(USGS_TNMACCESS_PRODUCTS_ENDPOINT)) {
        return new Response(tnmBody, {
          status: 200,
          headers: { "content-length": String(Buffer.byteLength(tnmBody)) },
        });
      }
      throw new Error(`Unexpected fixture network target: ${url}`);
    });
    const networkFetch = networkFetchMock as unknown as typeof fetch;

    const helper = vi.fn(async (input: DatasetCacheHelperRequest) => {
      if (input.operation === "reconcile") {
        return {
          url: input.reconciliation.url,
          declaredBytes: input.reconciliation.declaredBytes,
          authoritativeBytes: product.sizeBytes,
          corrected: false,
          warnings: [],
        };
      }
      if (input.operation === "download" || input.operation === "status") {
        return {
          cacheKey: input.request.cacheKey,
          status: "complete",
          downloadedBytes: product.sizeBytes,
          expectedBytes: product.sizeBytes,
          sha256: "b".repeat(64),
          resumed: false,
          quotaBytes: input.request.quotaBytes,
          cacheUsedBytes: product.sizeBytes,
          warnings: [],
        };
      }
      throw new Error(`Unexpected helper operation: ${input.operation}`);
    });

    const cliOptions = parseArguments([]).options;
    const adapter = createDatasetToolOperations(cliOptions, {
      fetch: networkFetch,
      helper,
      now: () => NOW,
    });
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "mcp-dataset-project",
          name: "MCP dataset fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({
      repository,
      scope: {
        actorId: "mcp-dataset-agent",
        readOnly: true,
        features: new Set(["projects", "rf", "datasets"]),
        projectRef: "mcp-dataset-project",
      },
      datasetOperations: adapter,
    });
    const client = new Client({ name: "mcp-dataset-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    const directDiscovery = await discoverDatasets(discoveryInput, networkFetch, () => NOW);
    const discovered = await client.callTool({
      name: "discover_datasets",
      arguments: discoveryInput,
    });
    expect(discovered.isError, JSON.stringify(discovered)).not.toBe(true);
    expect(discovered.structuredContent).toEqual(directDiscovery);

    const directDownload = await runDatasetOperation("download", { product }, cliOptions, helper);
    const downloaded = await client.callTool({
      name: "download_dataset",
      arguments: { sourceId: product.sourceId },
    });
    expect(downloaded.isError, JSON.stringify(downloaded)).not.toBe(true);
    expect(downloaded.structuredContent).toEqual(directDownload);

    const directTerrain = await acquireTerrainProfileContent(
      terrainInput,
      cliOptions,
      networkFetch,
      () => NOW,
    );
    const acquired = await client.callTool({
      name: "acquire_terrain_profile",
      arguments: terrainInput,
    });
    expect(acquired.isError, JSON.stringify(acquired)).not.toBe(true);
    expect(acquired.structuredContent).toMatchObject({
      sha256: directTerrain.sha256,
      content: directTerrain.content,
      profile_id: directTerrain.profile_id,
      sample_count: directTerrain.sample_count,
    });
    const content = String((acquired.structuredContent as Record<string, unknown>).content);
    expect(parseTerrainProfilePackage(content).profile.diagnostics.complete).toBe(true);

    const analyzed = await client.callTool({
      name: "analyze_terrain_package",
      arguments: {
        content,
        frequency_ghz: 6,
        transmitter_antenna_height_m_agl: 30,
        receiver_antenna_height_m_agl: 30,
        maximum_recommended_sample_spacing_m: 100,
      },
    });
    expect(analyzed.isError, JSON.stringify(analyzed)).not.toBe(true);
    expect(analyzed.structuredContent).toMatchObject({
      profile: { id: directTerrain.profile_id, sample_count: directTerrain.sample_count },
      package_handle: expect.stringMatching(/^[a-f0-9]{64}$/u),
    });

    expect(networkFetch).toHaveBeenCalled();
    for (const [target] of networkFetchMock.mock.calls) {
      expect(
        String(target).startsWith(USGS_EPQS_ENDPOINT) ||
          String(target).startsWith(USGS_TNMACCESS_PRODUCTS_ENDPOINT),
      ).toBe(true);
    }
  });
});
