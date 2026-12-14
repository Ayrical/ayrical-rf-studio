import { createEmptyProject, createProjectLedger, currentState } from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { climateFixture } from "../../../packages/terrain-core/test/fixtures/itu-grid-fixture.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-09-04T00:00:00.000Z";
describe("offline climate MCP contract", () => {
  it("returns model inputs and provenance on a read-only connection with no native adapter or ledger mutation", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "climate",
          name: "Climate",
          createdAt: NOW,
          actorId: "owner",
        }),
      ),
    );
    const before = currentState(await repository.load());
    const server = createPlannerMcpServer({
      repository,
      scope: {
        actorId: "reader",
        readOnly: true,
        projectRef: "climate",
        features: new Set(["datasets"]),
      },
    });
    const client = new Client({ name: "climate-test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    try {
      const tool = (await client.listTools()).tools.find(
        (tool) => tool.name === "lookup_climate_grid",
      );
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      const result = await client.callTool({
        name: "lookup_climate_grid",
        arguments: {
          dataset: "p530-19-dn75",
          latitude: 40,
          longitude: -105,
          source: {
            file_name: "dN75.csv",
            encoding: "utf8",
            content: climateFixture("dn75"),
            retrieved_at: NOW,
          },
        },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        status: "calculated",
        model_inputs: { refractivity_increase_dnd75_n_units: 20 },
        input_provenance: [{ checksum: expect.stringMatching(/^sha256:/) }],
      });
      expect(currentState(await repository.load())).toEqual(before);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
