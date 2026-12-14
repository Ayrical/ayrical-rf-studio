import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEmptyProject,
  createProjectLedger,
  exportProjectJson,
} from "@ayrical-rf/project-core";
import { parseTerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArguments } from "../../cli/src/arguments.js";
import { createDatasetToolOperations } from "../../cli/src/runner.js";
import type { ConnectionScope } from "../src/policy.js";
import { FileProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-09-07T12:00:00.000Z";
const terrainInput = { from_site_id: "baseline-a", to_site_id: "baseline-b", max_samples: 4 };

describe("terrain acquisition connection scope", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  async function connect(overrides: Partial<ConnectionScope> = {}) {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio-terrain-scope-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, "project.rfstudio");
    const state = createEmptyProject({
      projectId: "terrain-scope",
      name: "Terrain scope fixture",
      createdAt: NOW,
      actorId: "fixture-owner",
    });
    const provenance = { method: "manual" as const, actorId: "fixture-owner", recordedAt: NOW };
    state.scenarios.push({ id: "alternative", name: "Alternative", state: "draft", provenance });
    for (const scenarioId of ["baseline", "alternative"]) {
      for (const [index, suffix] of ["a", "b"].entries()) {
        state.sites.push({
          id: `${scenarioId}-${suffix}`,
          scenarioId,
          name: `${scenarioId} ${suffix}`,
          location: { latitude: 35 + index * 0.0001, longitude: -97 },
          tags: [],
          provenance,
        });
      }
    }
    const original = exportProjectJson(createProjectLedger(state));
    await writeFile(path, original);
    const network = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            value: 312.5,
            rasterId: 1,
            resolution: 10,
            attributes: { AcquisitionDate: "2025" },
          }),
          { status: 200 },
        ),
    );
    // The connection scope must win even when the host adapter options have no scenario selector.
    const options = parseArguments(["--project", path]).options;
    const server = createPlannerMcpServer({
      repository: new FileProjectRepository(path),
      scope: {
        actorId: "terrain-agent",
        readOnly: true,
        features: new Set(["datasets", "topology"]),
        projectRef: state.project.id,
        ...overrides,
      },
      datasetOperations: createDatasetToolOperations(options, {
        fetch: network as typeof fetch,
        now: () => NOW,
      }),
    });
    const client = new Client({ name: "terrain-scope-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return { client, network, path, original };
  }

  it.each([
    "from_site_id",
    "to_site_id",
  ] as const)("rejects an out-of-scope %s before contacting the terrain provider", async (endpoint) => {
    const { client, network, path, original } = await connect({ scenarioRef: "baseline" });
    const listed = await client.callTool({ name: "list_sites", arguments: {} });
    expect(listed.structuredContent).toMatchObject({
      count: 2,
      sites: [{ id: "baseline-a" }, { id: "baseline-b" }],
    });
    for (const siteId of ["alternative-a", "unknown-site"]) {
      const acquired = await client.callTool({
        name: "acquire_terrain_profile",
        arguments: { ...terrainInput, [endpoint]: siteId },
      });
      expect(acquired.isError).toBe(true);
      expect(acquired.structuredContent).toMatchObject({ code: "not_found" });
    }
    expect(network).not.toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it.each([
    { name: "scoped", scope: { scenarioRef: "baseline" }, from: "baseline-a", to: "baseline-b" },
    {
      name: "alternative scoped",
      scope: { scenarioRef: "alternative" },
      from: "alternative-a",
      to: "alternative-b",
    },
    { name: "unscoped", scope: {}, from: "alternative-a", to: "baseline-b" },
    {
      name: "branch",
      scope: { scenarioMode: "branch" as const },
      from: "alternative-a",
      to: "baseline-b",
    },
    {
      name: "datasets only",
      scope: { scenarioRef: "baseline", features: new Set(["datasets"] as const) },
      from: "baseline-a",
      to: "baseline-b",
    },
  ])("preserves $name site resolution without changing the ledger", async ({ scope, from, to }) => {
    const { client, network, path, original } = await connect(scope);
    const result = await client.callTool({
      name: "acquire_terrain_profile",
      arguments: { ...terrainInput, from_site_id: from, to_site_id: to },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    const content = String((result.structuredContent as Record<string, unknown>).content);
    const profile = parseTerrainProfilePackage(content).profile;
    expect(profile.diagnostics.complete).toBe(true);
    expect(profile.samples[0]?.position).toEqual({ latitude: 35, longitude: -97 });
    expect(profile.samples.at(-1)?.position).toEqual({ latitude: 35.0001, longitude: -97 });
    expect(network).toHaveBeenCalled();
    expect(await readFile(path, "utf8")).toBe(original);
  });

  it("accepts explicit coordinates without resolving sites in the scoped scenario", async () => {
    const { client, network } = await connect({ scenarioRef: "baseline" });
    const result = await client.callTool({
      name: "acquire_terrain_profile",
      arguments: {
        from: { latitude: 36, longitude: -98 },
        to: { latitude: 36.0001, longitude: -98 },
        max_samples: 4,
      },
    });
    expect(result.isError, JSON.stringify(result)).not.toBe(true);
    expect(network).toHaveBeenCalled();
  });

  it("rejects project scope mismatch before resolving site coordinates or contacting the provider", async () => {
    const { client, network } = await connect({ projectRef: "another-project" });
    const result = await client.callTool({
      name: "acquire_terrain_profile",
      arguments: terrainInput,
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ code: "authorization_denied" });
    expect(network).not.toHaveBeenCalled();
  });
});
