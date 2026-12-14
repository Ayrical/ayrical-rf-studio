import { describe, expect, it } from "vitest";
import {
  type Attachment,
  commitTransaction,
  compareProjectRevisions,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentState,
  listNamedRevisions,
  planCloneScenario,
  planRestoreScenarioFromRevision,
  type Site,
} from "../src/index.js";

const now = "2026-08-27T12:00:00.000Z";
const provenance = { method: "manual" as const, actorId: "user:test", recordedAt: now };
const site: Site = {
  id: "site:a",
  scenarioId: "baseline",
  name: "Tower A",
  location: { latitude: 35, longitude: -106 },
  regulatory: { asrRegistrationNumber: "1234567", fccCallSigns: ["WQAB123"] },
  tags: [],
  provenance,
};
const attachment: Attachment = {
  id: "attachment:a",
  scenarioId: "baseline",
  target: { entityType: "site", entityId: site.id },
  kind: "fcc-asr",
  filename: "asr.pdf",
  mediaType: "application/pdf",
  byteSize: 3,
  sha256: "a".repeat(64),
  tags: ["fcc"],
  provenance,
};

function ledgerWithSite() {
  return commitTransaction(
    createProjectLedger(
      createEmptyProject({
        projectId: "project:a",
        name: "A",
        createdAt: now,
        actorId: provenance.actorId,
      }),
    ),
    [{ type: "put-entity", entityType: "site", entity: site }],
    { transactionId: "tx:site", actorId: provenance.actorId, actorType: "human", occurredAt: now },
  );
}

describe("attachment review", () => {
  function withAttachment() {
    return commitTransaction(
      ledgerWithSite(),
      [{ type: "put-entity", entityType: "attachment", entity: attachment }],
      {
        transactionId: "tx:attachment",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: now,
      },
    );
  }

  it("includes attachment-only changes in project and scenario revision reviews", () => {
    const added = withAttachment();
    const removed = commitTransaction(
      added,
      [{ type: "delete-entity", entityType: "attachment", entityId: attachment.id }],
      {
        transactionId: "tx:remove-attachment",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: now,
      },
    );
    for (const options of [{}, { scenarioId: "baseline" }]) {
      expect(compareProjectRevisions(added, 1, 2, options)).toMatchObject({
        counts: { created: 1, updated: 0, deleted: 0 },
        changes: [{ entityType: "attachment", entityId: attachment.id, kind: "created" }],
        truncated: false,
      });
      expect(compareProjectRevisions(removed, 2, 3, options)).toMatchObject({
        counts: { created: 0, updated: 0, deleted: 1 },
        changes: [{ entityType: "attachment", entityId: attachment.id, kind: "deleted" }],
        truncated: false,
      });
    }
  });

  it("reports source documents omitted by both scenario clone and historical restore", () => {
    const ledger = withAttachment();
    const target = { id: "scenario:copy", name: "Copy" };
    const clone = planCloneScenario(
      currentState(ledger),
      { sourceScenarioId: "baseline", target },
      provenance,
    );
    const named = createNamedRevision(
      ledger,
      { name: "Documents reviewed", scenarioId: "baseline" },
      {
        transactionId: "tx:mark",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: now,
      },
    );
    const revision = listNamedRevisions(named)[0];
    if (!revision) throw new Error("Expected named revision");
    const restored = planRestoreScenarioFromRevision(
      named,
      { revisionId: revision.id, target },
      provenance,
    );
    for (const plan of [clone, restored]) {
      expect(plan.omittedEvidence).toEqual([
        { entityType: "attachment", entityId: attachment.id, reason: expect.any(String) },
      ]);
      expect(
        plan.commands.some(
          (command) => command.type === "put-entity" && command.entityType === "attachment",
        ),
      ).toBe(false);
    }
    expect(currentState(named).attachments).toEqual([attachment]);
  });
});
