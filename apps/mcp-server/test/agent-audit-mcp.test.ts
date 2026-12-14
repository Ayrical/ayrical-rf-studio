import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";

const NOW = "2026-07-17T12:00:00.000Z";

function structured(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null || !("structuredContent" in result)) {
    throw new Error("MCP result omitted structuredContent");
  }
  const content = result.structuredContent;
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    throw new Error("MCP result returned invalid structuredContent");
  }
  return content as Record<string, unknown>;
}

describe("full-agent MCP audit and recovery flow", () => {
  const cleanup: Array<() => Promise<void>> = [];
  afterEach(async () => Promise.all(cleanup.splice(0).map((close) => close())));

  it("changes once, rejects unsafe reversal, and recovers in dependency-safe audit order", async () => {
    const repository = new InMemoryProjectRepository(
      createProjectLedger(
        createEmptyProject({
          projectId: "agent-qualification",
          name: "Agent qualification fixture",
          createdAt: NOW,
          actorId: "fixture-owner",
        }),
      ),
    );
    const server = createPlannerMcpServer({
      repository,
      scope: {
        actorId: "qualification-agent",
        readOnly: false,
        features: new Set(FEATURE_GROUPS),
        projectRef: "agent-qualification",
      },
      now: () => NOW,
    });
    const client = new Client({ name: "agent-qualification", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    const createArguments = {
      expected_revision: 0,
      idempotency_key: "agent-create-site",
      reason: "Record the field-approved tower",
      site: {
        id: "north-tower",
        name: "North tower",
        location: { latitude: 41.8781, longitude: -87.6298 },
        structureType: "tower",
        structureHeightM: 30,
        tags: ["qualified"],
      },
    };
    const created = structured(
      await client.callTool({ name: "create_site", arguments: createArguments }),
    );
    expect(created).toMatchObject({
      committed_revision: 1,
      current_revision: 1,
      idempotent_replay: false,
      transaction: {
        actorId: "qualification-agent",
        actorType: "agent",
        reason: "Record the field-approved tower",
      },
      affected_entity_versions: [{ entity_type: "site", entity_id: "north-tower", version: 1 }],
      reversal: {
        tool: "revert_transaction",
        arguments: { expected_revision: 1 },
      },
    });
    const createTransaction = created.transaction as { id: string };

    const retried = structured(
      await client.callTool({ name: "create_site", arguments: createArguments }),
    );
    expect(retried).toMatchObject({
      transaction: { id: createTransaction.id },
      committed_revision: 1,
      current_revision: 1,
      idempotent_replay: true,
    });

    const updated = structured(
      await client.callTool({
        name: "update_site",
        arguments: {
          expected_revision: 1,
          idempotency_key: "agent-update-site",
          reason: "Apply the surveyed structure height",
          site_id: "north-tower",
          patch: { structureHeightM: 32 },
        },
      }),
    );
    const updateTransaction = updated.transaction as { id: string };
    expect(updated).toMatchObject({ committed_revision: 2, idempotent_replay: false });

    const unsafeRevert = await client.callTool({
      name: "revert_transaction",
      arguments: {
        expected_revision: 2,
        idempotency_key: "agent-unsafe-revert-create",
        reason: "Attempt out-of-order recovery",
        transaction_id: createTransaction.id,
      },
    });
    expect(unsafeRevert.isError).toBe(true);
    expect(structured(unsafeRevert)).toMatchObject({ code: "dependency_conflict" });
    expect(currentSnapshot(await repository.load()).revision).toBe(2);

    const revertedUpdate = structured(
      await client.callTool({
        name: "revert_transaction",
        arguments: {
          expected_revision: 2,
          idempotency_key: "agent-revert-update",
          reason: "Restore the recorded tower before removal",
          transaction_id: updateTransaction.id,
        },
      }),
    );
    expect(revertedUpdate).toMatchObject({
      committed_revision: 3,
      transaction: { revertsTransactionId: updateTransaction.id },
    });
    expect(currentState(await repository.load()).sites[0]?.structureHeightM).toBe(30);

    const revertedCreate = structured(
      await client.callTool({
        name: "revert_transaction",
        arguments: {
          expected_revision: 3,
          idempotency_key: "agent-revert-create",
          reason: "Remove the tower after restoring its original version",
          transaction_id: createTransaction.id,
        },
      }),
    );
    expect(revertedCreate).toMatchObject({
      committed_revision: 4,
      transaction: { revertsTransactionId: createTransaction.id },
    });
    expect(currentState(await repository.load()).sites).toEqual([]);

    const history = structured(
      await client.callTool({ name: "list_transactions", arguments: { limit: 10 } }),
    );
    expect(history).toMatchObject({
      revision: 4,
      total: 4,
      transactions: [
        { revertsTransactionId: createTransaction.id, actorId: "qualification-agent" },
        { revertsTransactionId: updateTransaction.id, actorId: "qualification-agent" },
        { id: updateTransaction.id, actorId: "qualification-agent" },
        { id: createTransaction.id, actorId: "qualification-agent" },
      ],
    });
    const original = structured(
      await client.callTool({
        name: "get_transaction",
        arguments: { transaction_id: createTransaction.id },
      }),
    );
    expect(original).toMatchObject({
      revision: 4,
      transaction: {
        id: createTransaction.id,
        actorId: "qualification-agent",
        reason: "Record the field-approved tower",
        events: [{ entityType: "site", after: { id: "north-tower" } }],
      },
    });
  });

  it("redacts mixed-scenario audit events and refuses to reverse the hidden portion", async () => {
    const initial = createEmptyProject({
      projectId: "scoped-agent-qualification",
      name: "Scoped agent qualification fixture",
      createdAt: NOW,
      actorId: "fixture-owner",
    });
    initial.scenarios.push({
      id: "private-design",
      name: "Private design",
      state: "draft",
      provenance: { method: "manual", actorId: "fixture-owner", recordedAt: NOW },
    });
    const mixed = commitTransaction(
      createProjectLedger(initial),
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            id: "visible-site",
            scenarioId: "baseline",
            name: "Visible site",
            location: { latitude: 41, longitude: -87 },
            tags: [],
            provenance: { method: "manual", actorId: "fixture-owner", recordedAt: NOW },
          },
        },
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            id: "private-site",
            scenarioId: "private-design",
            name: "Private customer site",
            location: { latitude: 42, longitude: -88 },
            tags: [],
            provenance: { method: "manual", actorId: "fixture-owner", recordedAt: NOW },
          },
        },
      ],
      {
        transactionId: "mixed-scenario-transaction",
        actorId: "fixture-owner",
        actorType: "human",
        occurredAt: NOW,
        expectedRevision: 0,
        reason: "Includes a private customer change",
      },
    );
    const repository = new InMemoryProjectRepository(mixed);
    const server = createPlannerMcpServer({
      repository,
      scope: {
        actorId: "scoped-qualification-agent",
        readOnly: false,
        features: new Set(FEATURE_GROUPS),
        projectRef: "scoped-agent-qualification",
        scenarioRef: "baseline",
      },
      now: () => NOW,
    });
    const client = new Client({ name: "scoped-agent-qualification", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    cleanup.push(async () => {
      await client.close();
      await server.close();
    });

    const history = structured(
      await client.callTool({ name: "list_transactions", arguments: { limit: 10 } }),
    );
    expect(history).toMatchObject({
      revision: 1,
      total: 1,
      transactions: [
        {
          view: "scenario-transaction",
          integrity: "redacted",
          scenarioId: "baseline",
          id: "mixed-scenario-transaction",
          events: [{ entityType: "site", after: { id: "visible-site" } }],
        },
      ],
    });
    expect(JSON.stringify(history)).not.toContain("private-site");
    expect(JSON.stringify(history)).not.toContain("Private customer site");
    expect(JSON.stringify(history)).not.toContain("Includes a private customer change");
    expect(JSON.stringify(history)).not.toContain("commandChecksum");
    expect(JSON.stringify(history)).not.toContain("chainChecksum");

    const transaction = structured(
      await client.callTool({
        name: "get_transaction",
        arguments: { transaction_id: "mixed-scenario-transaction" },
      }),
    );
    expect(transaction).toMatchObject({
      revision: 1,
      transaction: {
        view: "scenario-transaction",
        integrity: "redacted",
        scenarioId: "baseline",
        id: "mixed-scenario-transaction",
        events: [{ entityType: "site", after: { id: "visible-site" } }],
      },
    });
    expect(JSON.stringify(transaction)).not.toContain("private-site");
    expect(JSON.stringify(transaction)).not.toContain("Includes a private customer change");
    expect(JSON.stringify(transaction)).not.toContain("commandChecksum");
    expect(JSON.stringify(transaction)).not.toContain("chainChecksum");

    const rejected = await client.callTool({
      name: "revert_transaction",
      arguments: {
        expected_revision: 1,
        idempotency_key: "scoped-agent-mixed-revert",
        reason: "Must not reverse an undisclosed change",
        transaction_id: "mixed-scenario-transaction",
      },
    });
    expect(rejected.isError).toBe(true);
    expect(structured(rejected)).toMatchObject({
      code: "authorization_denied",
      authorization_scope: "scenario",
    });
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
    expect(
      currentState(await repository.load())
        .sites.map(({ id }) => id)
        .sort(),
    ).toEqual(["private-site", "visible-site"]);
  });
});
