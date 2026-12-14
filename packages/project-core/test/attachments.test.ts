import { describe, expect, it } from "vitest";
import {
  type Attachment,
  assertProjectLedgerIntegrity,
  assertProjectState,
  attachmentSchema,
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  currentState,
  exportProjectJson,
  importProjectJson,
  ProjectValidationError,
  projectScenario,
  revertTransaction,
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

describe("attachments", () => {
  it("requires scenario identity to exactly match a scenario-scoped target", () => {
    const ledger = ledgerWithSite();
    const { scenarioId: _scenarioId, ...attachmentWithoutScenario } = attachment;
    expect(() =>
      commitTransaction(
        ledger,
        [
          {
            type: "put-entity",
            entityType: "attachment",
            entity: attachmentWithoutScenario,
          },
        ],
        {
          transactionId: "tx:missing",
          actorId: provenance.actorId,
          actorType: "human",
          occurredAt: now,
        },
      ),
    ).toThrow(ProjectValidationError);
    expect(() =>
      commitTransaction(
        ledger,
        [
          {
            type: "put-entity",
            entityType: "attachment",
            entity: { ...attachment, scenarioId: "other" },
          },
        ],
        {
          transactionId: "tx:mismatch",
          actorId: provenance.actorId,
          actorType: "human",
          occurredAt: now,
        },
      ),
    ).toThrow(ProjectValidationError);
  });

  it("rejects dangling targets and project attachments with scenario IDs", () => {
    const ledger = ledgerWithSite();
    expect(() =>
      commitTransaction(
        ledger,
        [
          {
            type: "put-entity",
            entityType: "attachment",
            entity: attachmentSchema.parse({
              ...attachment,
              target: { entityType: "project" },
              scenarioId: "baseline",
            }),
          },
        ],
        {
          transactionId: "tx:project-scenario",
          actorId: provenance.actorId,
          actorType: "human",
          occurredAt: now,
        },
      ),
    ).toThrow(ProjectValidationError);
    expect(() =>
      commitTransaction(
        ledger,
        [
          {
            type: "put-entity",
            entityType: "attachment",
            entity: { ...attachment, target: { entityType: "device", entityId: "missing" } },
          },
        ],
        {
          transactionId: "tx:dangling",
          actorId: provenance.actorId,
          actorType: "human",
          occurredAt: now,
        },
      ),
    ).toThrow(ProjectValidationError);
  });

  it("preserves schema-3 history through reads, first attachment write, reopen and reversal", () => {
    const state = createEmptyProject({
      projectId: "old",
      name: "Old project",
      createdAt: now,
      actorId: provenance.actorId,
    });
    state.schemaVersion = 3;
    delete state.attachments;
    delete state.pmpEvaluations;
    const original = createProjectLedger(state);
    const bytes = exportProjectJson(original);
    const reopened = importProjectJson(bytes);
    expect(projectScenario(currentState(reopened), "baseline").state.attachments).toBeUndefined();
    expect(exportProjectJson(reopened)).toBe(bytes);
    const { scenarioId: _scenarioId, ...projectAttachment } = attachment;
    const changed = commitTransaction(
      reopened,
      [
        {
          type: "put-entity",
          entityType: "attachment",
          entity: {
            ...projectAttachment,
            target: { entityType: "project" },
          },
        },
      ],
      {
        transactionId: "first-attachment",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: now,
      },
    );
    expect(changed.snapshots[0]).toEqual(original.snapshots[0]);
    expect(currentState(changed).schemaVersion).toBe(3);
    const restored = importProjectJson(exportProjectJson(changed));
    const undone = revertTransaction(restored, "first-attachment", {
      transactionId: "undo-attachment",
      actorId: provenance.actorId,
      actorType: "human",
      occurredAt: now,
    });
    expect(currentState(undone).attachments).toEqual([]);
    expect(undone.snapshots[0]).toEqual(original.snapshots[0]);
    expect(() =>
      assertProjectLedgerIntegrity(importProjectJson(exportProjectJson(undone))),
    ).not.toThrow();
  });

  it("rejects malformed optional collections rather than treating null as historical absence", () => {
    const state = currentState(ledgerWithSite());
    expect(() => assertProjectState({ ...state, attachments: null })).toThrow(
      ProjectValidationError,
    );
    expect(() => assertProjectState({ ...state, pmpEvaluations: null })).toThrow(
      ProjectValidationError,
    );
  });

  it("round-trips metadata and site regulatory identifiers in the portable ledger", () => {
    const ledger = commitTransaction(
      ledgerWithSite(),
      [{ type: "put-entity", entityType: "attachment", entity: attachment }],
      {
        transactionId: "tx:attachment",
        actorId: provenance.actorId,
        actorType: "human",
        occurredAt: now,
      },
    );
    const restored = importProjectJson(exportProjectJson(ledger));
    expect(currentState(restored).attachments).toEqual([attachment]);
    expect(currentState(restored).sites[0]?.regulatory).toEqual(site.regulatory);
  });
});
