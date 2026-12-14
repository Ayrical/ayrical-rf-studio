import {
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  listNamedRevisions,
  type ProjectState,
} from "@ayrical-rf/project-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { type ConnectionScope, FEATURE_GROUPS } from "../src/policy.js";
import { InMemoryProjectRepository } from "../src/repository.js";
import { createPlannerMcpServer } from "../src/server.js";
import { PlannerMcpService } from "../src/service.js";
import { outputSchemaForTool } from "../src/tool-contracts.js";

const NOW = "2026-07-14T12:00:00.000Z";
const provenance = { method: "manual" as const, actorId: "owner", recordedAt: NOW };

function state(): ProjectState {
  const base = createEmptyProject({
    projectId: "project-1",
    name: "Named revision test",
    createdAt: NOW,
    actorId: "owner",
  });
  base.sites.push({
    id: "site-a",
    scenarioId: "baseline",
    name: "Site A",
    location: { latitude: 40, longitude: -90 },
    tags: [],
    provenance,
  });
  return base;
}

function scope(overrides: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    actorId: "revision-agent",
    readOnly: false,
    features: new Set(FEATURE_GROUPS),
    projectRef: "project-1",
    ...overrides,
  };
}

function repo() {
  return new InMemoryProjectRepository(createProjectLedger(state()));
}

function service(repository: InMemoryProjectRepository, overrides: Partial<ConnectionScope> = {}) {
  return new PlannerMcpService({ repository, scope: scope(overrides), now: () => NOW });
}

function envelope(revision: number, key: string, reason: string) {
  return { expected_revision: revision, idempotency_key: key, reason };
}

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});

async function connect(
  repository: InMemoryProjectRepository,
  overrides: Partial<ConnectionScope> = {},
) {
  const server = createPlannerMcpServer({
    repository,
    scope: scope(overrides),
    now: () => NOW,
  });
  const client = new Client({ name: "named-revision-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanup.push(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

function structured(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null || !("structuredContent" in result)) {
    throw new Error("MCP result omitted structuredContent");
  }
  return result.structuredContent as Record<string, unknown>;
}

describe("named revisions over the MCP transport", () => {
  it("names, lists, gets, compares, and restores a revision entirely over the wire", async () => {
    // The domain and CLI already supported this lifecycle; the point of this test is that an MCP
    // client can complete it without a transport-free side channel.
    const repository = repo();
    const client = await connect(repository);

    const created = await client.callTool({
      name: "create_named_revision",
      arguments: {
        ...envelope(0, "name-baseline", "Pin the accepted baseline"),
        revision: { name: "Accepted baseline", scenarioId: "baseline" },
      },
    });
    expect(created.isError).not.toBe(true);
    expect(structured(created).committed_revision).toBe(1);

    // A change after the marker so the diff has something truthful to report.
    await client.callTool({
      name: "create_site",
      arguments: {
        ...envelope(1, "add-site-b", "Add a second site"),
        site: {
          id: "site-b",
          scenarioId: "baseline",
          name: "Site B",
          location: { latitude: 41, longitude: -91 },
          tags: [],
        },
      },
    });

    const listed = structured(
      await client.callTool({ name: "list_named_revisions", arguments: {} }),
    );
    expect(outputSchemaForTool("list_named_revisions").safeParse(listed).success).toBe(true);
    expect(listed.total).toBe(1);
    const markers = listed.named_revisions as Array<{ id: string; projectRevision: number }>;
    const markerId = markers[0]?.id as string;

    const fetched = structured(
      await client.callTool({
        name: "get_named_revision",
        arguments: { revision_id: markerId },
      }),
    );
    expect(outputSchemaForTool("get_named_revision").safeParse(fetched).success).toBe(true);

    const diff = structured(
      await client.callTool({
        name: "compare_revisions",
        arguments: { left_revision: 0, right_revision: 2 },
      }),
    );
    expect(outputSchemaForTool("compare_revisions").safeParse(diff).success).toBe(true);
    expect(diff.semantics).toBe("bounded-structural-revision-diff");
    expect((diff.diff as { counts: { created: number } }).counts.created).toBe(1);

    const restored = structured(
      await client.callTool({
        name: "restore_scenario_from_revision",
        arguments: {
          ...envelope(2, "restore-baseline", "Recover the accepted baseline"),
          revision_id: markerId,
          target: { id: "recovered", name: "Recovered baseline" },
        },
      }),
    );
    expect(outputSchemaForTool("restore_scenario_from_revision").safeParse(restored).success).toBe(
      true,
    );
    // Restore is forward-only: it materializes a new scenario and never rewinds the head.
    expect(restored.committed_revision).toBe(3);
    expect((restored.restored_from as { head_reset: boolean }).head_reset).toBe(false);
    expect((restored.restored_from as { inheritance: string }).inheritance).toBe("none");
  });

  it("refuses to revert a marker so history cannot be silently unnamed", async () => {
    // Immutability is the whole contract of a marker. Exposing creation over MCP must not create a
    // deletion path through the generic revert tool.
    const repository = repo();
    const api = service(repository);
    const created = await api.createNamedRevision({
      ...envelope(0, "name-it", "Pin it"),
      revision: { name: "Pinned" },
    });
    const client = await connect(repository);
    const reverted = await client.callTool({
      name: "revert_transaction",
      arguments: {
        ...envelope(1, "revert-marker", "Attempt to unname"),
        transaction_id: created.transaction.id,
      },
    });
    expect(reverted.isError).toBe(true);
    expect(JSON.stringify(structured(reverted))).toContain("immutable");
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
  });

  it("binds a scenario marker to its own scenario's content and leaves a project marker project-wide", async () => {
    // A scenario-scoped marker must pin exactly what THAT scenario looked like. If the bound
    // checksum drifted with unrelated scenarios it could not verify "restore this scenario as it
    // was", and if it ignored the scenario's own edits it would verify nothing at all.
    const repository = repo();
    const api = service(repository);
    await api.createScenario({
      ...envelope(0, "make-alt", "Add an unrelated alternative"),
      scenario: { id: "alt", name: "Alternative" },
    });
    await api.createNamedRevision({
      ...envelope(1, "pin-one", "Pin baseline"),
      revision: { name: "Baseline pin one", scenarioId: "baseline" },
    });
    // An edit to an unrelated scenario must not move the baseline projection checksum.
    await api.createSite({
      ...envelope(2, "alt-site", "Add a site to the alternative"),
      site: {
        id: "alt-site",
        scenarioId: "alt",
        name: "Alt site",
        location: { latitude: 42, longitude: -92 },
        tags: [],
      },
    });
    await api.createNamedRevision({
      ...envelope(3, "pin-two", "Pin baseline again"),
      revision: { name: "Baseline pin two", scenarioId: "baseline" },
    });
    // An edit to the scenario itself must move it.
    await api.createSite({
      ...envelope(4, "baseline-site", "Add a site to baseline"),
      site: {
        id: "baseline-site",
        scenarioId: "baseline",
        name: "Baseline site",
        location: { latitude: 43, longitude: -93 },
        tags: [],
      },
    });
    await api.createNamedRevision({
      ...envelope(5, "pin-three", "Pin baseline after its own edit"),
      revision: { name: "Baseline pin three", scenarioId: "baseline" },
    });
    await api.createNamedRevision({
      ...envelope(6, "project-marker", "Pin the project"),
      revision: { name: "Project pin" },
    });

    const [one, two, three, projectMarker] = listNamedRevisions(await repository.load());
    expect(one?.scenarioId).toBe("baseline");
    expect(two?.scenarioChecksum).toBe(one?.scenarioChecksum);
    expect(three?.scenarioChecksum).not.toBe(one?.scenarioChecksum);
    // A project-wide marker stays project-wide and binds no scenario projection.
    expect(projectMarker?.scenarioId).toBeUndefined();
    expect(projectMarker?.scenarioChecksum).toBeUndefined();
    // Every marker still pins a complete project revision, scoped or not.
    expect(projectMarker?.stateChecksum).toBeTypeOf("string");
    expect(one?.stateChecksum).toBeTypeOf("string");
  });

  it("hides other scenarios' markers and refuses restore on a scenario-scoped connection", async () => {
    // Scenario scope is an authorization boundary, not a filter convenience: a scoped client must
    // not learn that other scenarios' markers exist, and must not be able to mint a new scenario.
    const repository = repo();
    const unscoped = service(repository);
    await unscoped.createScenario({
      ...envelope(0, "make-alt", "Add an alternative"),
      scenario: { id: "alt", name: "Alternative" },
    });
    await unscoped.createNamedRevision({
      ...envelope(1, "baseline-marker", "Pin baseline"),
      revision: { name: "Baseline pin", scenarioId: "baseline" },
    });
    await unscoped.createNamedRevision({
      ...envelope(2, "alt-marker", "Pin alt"),
      revision: { name: "Alt pin", scenarioId: "alt" },
    });

    const scoped = service(repository, { scenarioRef: "alt" });
    const visible = (await scoped.listNamedRevisions({})) as {
      named_revisions: Array<{ name: string }>;
      total: number;
    };
    expect(visible.total).toBe(1);
    expect(visible.named_revisions.map(({ name }) => name)).toEqual(["Alt pin"]);

    const baselineMarker = listNamedRevisions(await repository.load()).find(
      ({ name }) => name === "Baseline pin",
    );
    await expect(
      scoped.getNamedRevision({ revision_id: baselineMarker?.id as string }),
    ).rejects.toThrow(/not found in this scope/u);
    await expect(
      scoped.restoreScenarioFromRevision({
        ...envelope(3, "scoped-restore", "Try to restore"),
        revision_id: baselineMarker?.id as string,
        target: { id: "sneaky", name: "Sneaky" },
      }),
    ).rejects.toThrow(/unavailable in scenario scope/u);
  });

  it("replays an identical cross-client retry without advancing history", async () => {
    // Two clients racing the same intent must not produce two markers for one decision.
    const repository = repo();
    const clientA = service(repository);
    const clientB = service(repository);
    const request = {
      ...envelope(0, "shared-key", "Pin the agreed baseline"),
      revision: { name: "Agreed baseline" },
    };
    const first = await clientA.createNamedRevision(request);
    const second = await clientB.createNamedRevision(request);
    expect(first.idempotent_replay).toBe(false);
    expect(second.idempotent_replay).toBe(true);
    expect(second.transaction.id).toBe(first.transaction.id);
    expect(currentSnapshot(await repository.load()).revision).toBe(1);
    expect(listNamedRevisions(await repository.load())).toHaveLength(1);
  });

  it("rejects a diverging cross-client reuse of one idempotency key", async () => {
    // Reusing a key for a different decision is a client bug; silently accepting it would attribute
    // the wrong name to a revision.
    const repository = repo();
    const api = service(repository);
    await api.createNamedRevision({
      ...envelope(0, "same-key", "Pin one thing"),
      revision: { name: "First name" },
    });
    await expect(
      api.createNamedRevision({
        ...envelope(0, "same-key", "Pin one thing"),
        revision: { name: "Different name" },
      }),
    ).rejects.toThrow(/idempotency_key was already used/u);
  });

  it("rejects a duplicate name that differs only by Unicode normalization or case", async () => {
    // Marker names are the human handle for a revision. Two markers that render identically would
    // make "restore the accepted baseline" ambiguous.
    const repository = repo();
    const api = service(repository);
    await api.createNamedRevision({
      ...envelope(0, "first-name", "Pin it"),
      revision: { name: "Accepted Ångstrom" },
    });
    await expect(
      api.createNamedRevision({
        ...envelope(1, "second-name", "Pin it again"),
        // NFKC-equivalent (U+212B ANGSTROM SIGN) and different case.
        revision: { name: "accepted Ångstrom" },
      }),
    ).rejects.toThrow(/already exists/u);
  });
});
