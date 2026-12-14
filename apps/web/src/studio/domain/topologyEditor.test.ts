import { currentSnapshot, currentState, revertTransaction } from "@ayrical-rf/project-core";
import { calculateStoredLinkFspl } from "@ayrical-rf/rf-project";
import { describe, expect, it } from "vitest";
import { createDemoLedger } from "../test/demoProject";
import { reverseLastTransaction as reverseAsUser } from "./projectStore";
import { commitTopologyCommands, deletionImpact, manualProvenance } from "./topologyEditor";

describe("desktop topology mutations", () => {
  function withDurableFspl() {
    const ledger = createDemoLedger();
    return calculateStoredLinkFspl(
      ledger,
      {
        rfLinkId: "link-lookout-north",
        designId: "design:desktop:test",
        calculationId: "calculation:desktop:test",
      },
      {
        transactionId: "transaction:desktop:test-fspl",
        expectedRevision: currentSnapshot(ledger).revision,
        occurredAt: "2026-07-14T21:59:00.000Z",
        reason: "Record test FSPL",
        actorId: "user:local",
        actorType: "human",
      },
    ).ledger;
  }

  it("commits a typed manual edit with actor and source provenance", () => {
    const before = createDemoLedger();
    const site = currentState(before).sites[0];
    if (!site) throw new Error("demo site missing");
    const occurredAt = "2026-07-14T22:00:00.000Z";
    const result = commitTopologyCommands(
      before,
      [
        {
          type: "put-entity",
          entityType: "site",
          entity: {
            ...site,
            name: "Lookout Mountain East",
            provenance: manualProvenance(occurredAt),
          },
        },
      ],
      1,
      "Update surveyed site name",
      occurredAt,
    );

    expect(currentState(result.ledger).sites[0]).toMatchObject({
      name: "Lookout Mountain East",
      provenance: {
        method: "manual",
        actorId: "user:local",
        source: "Ayrical RF Studio desktop editor",
      },
    });
    expect(result.ledger.transactions.at(-1)).toMatchObject({
      actorId: "user:local",
      actorType: "human",
      baseRevision: 1,
      reason: "Update surveyed site name",
    });
  });

  it("rejects stale optimistic revisions without changing the ledger", () => {
    const ledger = createDemoLedger();
    const site = currentState(ledger).sites[0];
    if (!site) throw new Error("demo site missing");
    expect(() =>
      commitTopologyCommands(
        ledger,
        [{ type: "put-entity", entityType: "site", entity: { ...site, name: "Stale" } }],
        0,
        "Stale write",
        "2026-07-14T22:01:00.000Z",
      ),
    ).toThrow("Expected revision 0, but current revision is 1");
    expect(currentState(ledger).sites[0]?.name).toBe("Lookout Mountain");
  });

  it("deletes dependencies in referential order and one undo restores the exact state", () => {
    const before = createDemoLedger();
    const originalState = currentState(before);
    const impact = deletionImpact(originalState, "site", "site-lookout");

    expect(impact.labels).toEqual([
      "RF link: Lookout ↔ North Ridge",
      "IP address: 10.42.1.1",
      "IP address: 10.42.1.12",
      "IP address: 10.42.1.21",
      "IP address: 10.42.1.253",
      "Interface: sector-1",
      "Interface: management",
      "Interface: backup-wan",
      "Interface: management",
      "Device: South Sector PTMP AP",
      "Device: North Ridge Radio",
      "Device: Demo Backup Egress",
      "Device: Core Switch",
      "site: Lookout Mountain",
    ]);

    const deleted = commitTopologyCommands(
      before,
      impact.commands,
      1,
      "Delete site and dependencies",
      "2026-07-14T22:02:00.000Z",
    ).ledger;
    const deletedState = currentState(deleted);
    expect(deletedState.sites.map((site) => site.id)).not.toContain("site-lookout");
    expect(deletedState.rfLinks).toHaveLength(0);
    expect(deletedState.devices.filter((device) => device.siteId === "site-lookout")).toHaveLength(
      0,
    );

    const restored = reverseLastTransaction(deleted, "2026-07-14T22:03:00.000Z");
    expect(currentState(restored)).toEqual(originalState);
    expect(restored.transactions.at(-1)?.revertsTransactionId).toBe(
      deleted.transactions.at(-1)?.id,
    );
  });

  it("clears equipment assignments before deleting a catalog binding", () => {
    const state = currentState(createDemoLedger());
    const impact = deletionImpact(state, "equipment", "equipment:demo-11-lookout");
    expect(impact.commands).toEqual([
      expect.objectContaining({
        type: "put-entity",
        entityType: "device",
        entity: expect.not.objectContaining({ equipmentId: expect.anything() }),
      }),
      {
        type: "delete-entity",
        entityType: "equipment",
        entityId: "equipment:demo-11-lookout",
      },
    ]);
  });

  it("marks durable RF output stale in the same reversible link edit", () => {
    const before = withDurableFspl();
    const link = currentState(before).rfLinks[0];
    if (!link) throw new Error("demo link missing");
    const edited = commitTopologyCommands(
      before,
      [
        {
          type: "put-entity",
          entityType: "rfLink",
          entity: { ...link, frequencyMHz: (link.frequencyMHz ?? 0) + 500 },
        },
      ],
      currentSnapshot(before).revision,
      "Change planned frequency",
      "2026-07-14T22:04:00.000Z",
    ).ledger;

    expect(currentState(edited).rfCalculations[0]).toMatchObject({
      id: "calculation:desktop:test",
      status: "stale",
    });
    expect(currentState(edited).rfCalculations[0]?.stalenessReason).toContain(
      "engineering inputs changed",
    );
    expect(currentState(edited).rfDesigns[0]).toMatchObject({
      revision: 2,
      status: "incomplete",
      missingInputs: [{ path: "rfLink.engineeringInputs" }],
    });
    expect(edited.transactions.at(-1)?.events).toHaveLength(3);

    const oldDesignAttempt = calculateStoredLinkFspl(
      edited,
      {
        rfLinkId: link.id,
        designId: "design:desktop:test",
        calculationId: "calculation:desktop:old-design",
      },
      {
        transactionId: "transaction:desktop:old-design",
        expectedRevision: currentSnapshot(edited).revision,
        occurredAt: "2026-07-14T22:05:00.000Z",
        reason: "Attempt recalculation before design review",
        actorId: "user:local",
        actorType: "human",
      },
    ).ledger;
    expect(
      currentState(oldDesignAttempt).rfCalculations.find(
        ({ id }) => id === "calculation:desktop:old-design",
      ),
    ).toMatchObject({
      status: "blocked",
      missingInputs: [{ path: "rfLink.engineeringInputs" }],
    });

    const withoutAttempt = reverseLastTransaction(oldDesignAttempt, "2026-07-14T22:06:00.000Z");
    expect(currentState(withoutAttempt)).toEqual(currentState(edited));

    const editedTransactionId = edited.transactions.at(-1)?.id;
    if (!editedTransactionId) throw new Error("Expected topology transaction");
    const restored = revertTransaction(withoutAttempt, editedTransactionId, {
      transactionId: "transaction:desktop:undo-link-edit",
      actorId: "user:local",
      actorType: "human",
      occurredAt: "2026-07-14T22:07:00.000Z",
      expectedRevision: currentSnapshot(withoutAttempt).revision,
      reason: "Undo RF link edit",
    });
    expect(currentState(restored)).toEqual(currentState(before));
  });

  it("cascades durable RF records when their stored link is deleted", () => {
    const before = withDurableFspl();
    const originalState = currentState(before);
    const impact = deletionImpact(originalState, "site", "site-lookout");
    const deleted = commitTopologyCommands(
      before,
      impact.commands,
      currentSnapshot(before).revision,
      "Delete site and RF records",
      "2026-07-14T22:06:00.000Z",
    ).ledger;

    expect(currentState(deleted).rfLinks).toHaveLength(0);
    expect(currentState(deleted).rfDesigns).toHaveLength(0);
    expect(currentState(deleted).rfCalculations).toHaveLength(0);

    const restored = reverseLastTransaction(deleted, "2026-07-14T22:07:00.000Z");
    expect(currentState(restored)).toEqual(originalState);
  });
});

function reverseLastTransaction(ledger: Parameters<typeof reverseAsUser>[0], occurredAt: string) {
  return reverseAsUser(ledger, occurredAt, "signed-in-editor");
}
