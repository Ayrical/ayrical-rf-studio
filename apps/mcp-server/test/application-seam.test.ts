import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEmptyProject,
  createProjectLedger,
  currentSnapshot,
  currentState,
} from "@ayrical-rf/project-core";
import { afterEach, describe, expect, it } from "vitest";
import { FEATURE_GROUPS } from "../src/policy.js";
import { FileProjectRepository } from "../src/repository.js";
import { PlannerMcpService } from "../src/service.js";

const NOW = "2026-07-22T12:00:00.000Z";
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("transport-free planner application seam", () => {
  it("creates a genesis file exclusively and never overwrites an existing destination", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio repository Ω "));
    directories.push(directory);
    const path = join(directory, "Project with spaces Ω.rfstudio");
    const ledger = createProjectLedger(
      createEmptyProject({
        projectId: "exclusive-create",
        name: "Exclusive create",
        actorId: "owner",
        createdAt: NOW,
      }),
    );
    const repository = new FileProjectRepository(path);
    await repository.create(ledger);
    await expect(repository.load()).resolves.toEqual(ledger);
    await expect(repository.create(ledger)).rejects.toThrow("already exists");
    await expect(repository.load()).resolves.toEqual(ledger);
  });

  it("attributes CLI human writes without changing the MCP-compatible agent default", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio attribution "));
    directories.push(directory);
    const path = join(directory, "attribution.rfstudio");
    const repository = new FileProjectRepository(path);
    await repository.create(
      createProjectLedger(
        createEmptyProject({
          projectId: "attribution",
          name: "Attribution",
          actorId: "owner",
          createdAt: NOW,
        }),
      ),
    );
    const service = new PlannerMcpService({
      repository,
      scope: {
        actorId: "human-operator",
        readOnly: false,
        features: new Set(FEATURE_GROUPS),
      },
      actorType: "human",
      provenanceMethod: "manual",
      provenanceSource: "Ayrical RF Studio CLI human workflow",
      now: () => NOW,
    });
    const result = await service.createSite({
      expected_revision: 0,
      idempotency_key: "human-site",
      reason: "Add a surveyed endpoint",
      site: {
        id: "north",
        name: "North",
        location: { latitude: 41.9, longitude: -87.6 },
        tags: [],
      },
    });
    expect(result.transaction.actorType).toBe("human");
    expect(currentState(await repository.load()).sites[0]?.provenance).toMatchObject({
      method: "manual",
      actorId: "human-operator",
    });
  });

  it("shares named revision diff and non-destructive scenario restore with CLI callers", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rfstudio revisions "));
    directories.push(directory);
    const repository = new FileProjectRepository(join(directory, "revisions.rfstudio"));
    await repository.create(
      createProjectLedger(
        createEmptyProject({
          projectId: "revisions",
          name: "Revisions",
          actorId: "owner",
          createdAt: NOW,
        }),
      ),
    );
    const service = new PlannerMcpService({
      repository,
      scope: {
        actorId: "history-operator",
        readOnly: false,
        features: new Set(FEATURE_GROUPS),
      },
      actorType: "human",
      provenanceMethod: "manual",
      now: () => NOW,
    });
    await service.createSite({
      expected_revision: 0,
      idempotency_key: "site",
      reason: "Add surveyed site",
      site: {
        id: "surveyed",
        scenarioId: "baseline",
        name: "Surveyed",
        location: { latitude: 41.9, longitude: -87.6 },
        tags: [],
      },
    });
    const first = await service.createNamedRevision({
      expected_revision: 1,
      idempotency_key: "first-marker",
      reason: "Mark accepted survey",
      revision: { name: "Survey accepted", scenarioId: "baseline" },
    });
    const firstEvent = first.transaction.events[0];
    if (firstEvent?.type !== "revision.named") throw new Error("Expected first marker");
    await service.updateSite({
      expected_revision: 2,
      idempotency_key: "redesign",
      reason: "Rename during redesign",
      site_id: "surveyed",
      patch: { name: "Redesigned" },
    });
    const second = await service.createNamedRevision({
      expected_revision: 3,
      idempotency_key: "second-marker",
      reason: "Mark redesign",
      revision: { name: "Redesign complete", scenarioId: "baseline" },
    });
    const secondEvent = second.transaction.events[0];
    if (secondEvent?.type !== "revision.named") throw new Error("Expected second marker");
    await expect(
      service.compareNamedRevisions({
        left_revision_id: firstEvent.revision.id,
        right_revision_id: secondEvent.revision.id,
      }),
    ).resolves.toMatchObject({
      diff: { counts: { created: 0, updated: 1, deleted: 0 } },
    });
    const restored = await service.restoreScenarioFromRevision({
      expected_revision: 4,
      idempotency_key: "restore",
      reason: "Recover accepted survey",
      revision_id: firstEvent.revision.id,
      target: { id: "recovered", name: "Recovered survey" },
    });
    expect(restored.restored_from).toMatchObject({
      source_scenario_id: "baseline",
      head_reset: false,
    });
    const ledger = await repository.load();
    expect(currentSnapshot(ledger).revision).toBe(5);
    expect(
      currentState(ledger).sites.find(({ scenarioId }) => scenarioId === "recovered")?.name,
    ).toBe("Surveyed");
    await expect(
      service.revertTransaction({
        expected_revision: 5,
        idempotency_key: "forbidden-marker-revert",
        reason: "Prove marker immutability",
        transaction_id: first.transaction.id,
      }),
    ).rejects.toThrow(/immutable/u);
  });
});
