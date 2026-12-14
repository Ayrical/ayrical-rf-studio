import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createEmptyProject, createProjectLedger } from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_GUIDE_MARKDOWN } from "../src/agent-guide.generated.js";
import { AGENT_GUIDE_RESOURCE_URI } from "../src/agent-guide-resource.js";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-07-14T12:00:00.000Z";

const guideDocPath = fileURLToPath(new URL("../../../docs/agent-guide.md", import.meta.url));

function ledger() {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project-1",
      name: "Test Network",
      createdAt: NOW,
      actorId: "owner-1",
    }),
  );
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "agent-7",
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "project-1",
    ...overrides,
  };
}

describe("agent guide MCP resource", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(cleanup.splice(0).map((close) => close()));
  });

  async function clientFor(connectionScope: ConnectionScope) {
    const server = createPlannerMcpServer({
      repository: new InMemoryProjectRepository(ledger()),
      scope: connectionScope,
      now: () => NOW,
    });
    const client = new Client({ name: "guide-test", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });
    return client;
  }

  // Guards against drift: the resource must serve exactly what a CLI user reads,
  // so the generated constant has to equal docs/agent-guide.md byte for byte.
  // If this fails, run `pnpm --filter @ayrical-rf/mcp-server generate:agent-guide`.
  it("serves docs/agent-guide.md verbatim from the generated source", async () => {
    const doc = await readFile(guideDocPath, "utf8");
    expect(AGENT_GUIDE_MARKDOWN).toBe(doc);
  });

  it("lets an MCP-only agent list and read the guide", async () => {
    const client = await clientFor(scope());
    const doc = await readFile(guideDocPath, "utf8");

    const resources = (await client.listResources()).resources;
    const entry = resources.find((resource) => resource.uri === AGENT_GUIDE_RESOURCE_URI);
    expect(entry).toMatchObject({ name: "agent-guide", mimeType: "text/markdown" });

    const read = await client.readResource({ uri: AGENT_GUIDE_RESOURCE_URI });
    expect(read.contents).toEqual([
      { uri: AGENT_GUIDE_RESOURCE_URI, mimeType: "text/markdown", text: doc },
    ]);
  });

  // Guidance is read-only reference; a read-only connection must still reach it.
  it("exposes the guide on read-only connections", async () => {
    const client = await clientFor(scope({ readOnly: true }));
    const read = await client.readResource({ uri: AGENT_GUIDE_RESOURCE_URI });
    expect(read.contents).toEqual([
      { uri: AGENT_GUIDE_RESOURCE_URI, mimeType: "text/markdown", text: AGENT_GUIDE_MARKDOWN },
    ]);
  });
});
