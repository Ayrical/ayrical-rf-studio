import {
  canonicalStringify,
  commitTransaction,
  currentSnapshot,
  currentState,
  listNamedRevisions,
  type ProjectCommand,
  type ProjectLedger,
  projectScenario,
  type Site,
} from "@ayrical-rf/project-core";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CloudFixture, USER } from "../test/cloudFixture";
import { createDemoLedger } from "../test/demoProject";
import {
  canRedo,
  canUndo,
  DEMO_SEED_TRANSACTION,
  redoLastTransaction as redoAsUser,
  undoLastTransaction as undoAsUser,
  useProjectStore,
} from "./projectStore";

function undoLastTransaction(ledger: ProjectLedger, occurredAt: string) {
  return undoAsUser(ledger, occurredAt, USER);
}
function redoLastTransaction(ledger: ProjectLedger, occurredAt: string) {
  return redoAsUser(ledger, occurredAt, USER);
}
function addDraftSite(
  ledger: ProjectLedger,
  input: Pick<Site, "id" | "name" | "location">,
  occurredAt: string,
) {
  return commitTransaction(
    ledger,
    [
      {
        type: "put-entity",
        entityType: "site",
        entity: {
          ...input,
          scenarioId: "baseline",
          tags: [],
          provenance: { method: "manual", actorId: USER, recordedAt: occurredAt },
        },
      },
    ],
    {
      transactionId: crypto.randomUUID(),
      actorId: USER,
      actorType: "human",
      occurredAt,
      expectedRevision: currentSnapshot(ledger).revision,
      reason: `Add planned site ${input.name}`,
    },
  );
}
function renderCloudStore() {
  const server = new CloudFixture(createDemoLedger());
  vi.stubGlobal("fetch", vi.fn(server.fetch));
  const input = server.input();
  return renderHook(() => useProjectStore(input));
}
afterEach(() => vi.unstubAllGlobals());
describe("portable project behavior through verified cloud persistence", () => {
  it("walks two independent edits backward and forward without toggling history", async () => {
    const addedA = addDraftSite(
      createDemoLedger(),
      { id: "site:a", name: "Site A", location: { latitude: 40, longitude: -105 } },
      "2026-07-14T16:00:00.000Z",
    );
    const addedB = addDraftSite(
      addedA,
      { id: "site:b", name: "Site B", location: { latitude: 40.1, longitude: -105.1 } },
      "2026-07-14T16:01:00.000Z",
    );
    expect(currentState(addedB).sites).toHaveLength(4);
    expect(canUndo(addedB)).toBe(true);

    const undoneB = undoLastTransaction(addedB, "2026-07-14T16:02:00.000Z");
    expect(currentState(undoneB).sites.some(({ id }) => id === "site:b")).toBe(false);
    expect(currentState(undoneB).sites.some(({ id }) => id === "site:a")).toBe(true);
    const undoneA = undoLastTransaction(undoneB, "2026-07-14T16:03:00.000Z");
    expect(currentState(undoneA).sites).toHaveLength(2);
    expect(canUndo(undoneA)).toBe(false);
    expect(canRedo(undoneA)).toBe(true);

    const redoneA = redoLastTransaction(undoneA, "2026-07-14T16:04:00.000Z");
    expect(currentState(redoneA).sites.some(({ id }) => id === "site:a")).toBe(true);
    expect(currentState(redoneA).sites.some(({ id }) => id === "site:b")).toBe(false);
    const redoneB = redoLastTransaction(redoneA, "2026-07-14T16:05:00.000Z");
    expect(currentState(redoneB).sites).toHaveLength(4);
    expect(canUndo(redoneB)).toBe(true);
    expect(canRedo(redoneB)).toBe(false);
    expect(redoneB.transactions).toHaveLength(7);
  });

  it("clears the redo chain when a new edit branches after undo", async () => {
    const addedA = addDraftSite(
      createDemoLedger(),
      { id: "site:a", name: "Site A", location: { latitude: 40, longitude: -105 } },
      "2026-07-14T17:00:00.000Z",
    );
    const addedB = addDraftSite(
      addedA,
      { id: "site:b", name: "Site B", location: { latitude: 40.1, longitude: -105.1 } },
      "2026-07-14T17:01:00.000Z",
    );
    const undoneB = undoLastTransaction(addedB, "2026-07-14T17:02:00.000Z");
    expect(canRedo(undoneB)).toBe(true);

    const branched = addDraftSite(
      undoneB,
      { id: "site:c", name: "Site C", location: { latitude: 40.2, longitude: -105.2 } },
      "2026-07-14T17:03:00.000Z",
    );
    expect(canRedo(branched)).toBe(false);
    expect(currentState(branched).sites.some(({ id }) => id === "site:b")).toBe(false);
    expect(currentState(branched).sites.some(({ id }) => id === "site:c")).toBe(true);

    const undoneC = undoLastTransaction(branched, "2026-07-14T17:04:00.000Z");
    expect(currentState(undoneC).sites.some(({ id }) => id === "site:a")).toBe(true);
    expect(currentState(undoneC).sites.some(({ id }) => id === "site:b")).toBe(false);
    expect(currentState(undoneC).sites.some(({ id }) => id === "site:c")).toBe(false);
  });

  it("creates, clones, switches, archives, restores, and reverses materialized scenarios", async () => {
    const { result } = renderCloudStore();
    const initialRevision = result.current.revision;
    let cloneResult: Awaited<ReturnType<typeof result.current.cloneScenario>> | undefined;

    await act(async () => {
      cloneResult = await result.current.cloneScenario(
        "baseline",
        "Resilient path",
        initialRevision,
      );
    });
    expect(cloneResult).toMatchObject({ ok: true });
    if (!cloneResult?.ok) throw new Error("Expected scenario clone to succeed");
    const clonedScenarioId = cloneResult.scenarioId;
    expect(result.current.revision).toBe(initialRevision + 1);
    expect(result.current.scenarios).toHaveLength(2);

    act(() => result.current.setActiveScenarioId(clonedScenarioId));
    expect(result.current.activeScenarioId).toBe(clonedScenarioId);
    expect(result.current.scenarioProjectState.sites).toHaveLength(2);
    expect(result.current.scenarioProjectState.rfLinks).toHaveLength(1);
    expect(result.current.scenarioProjectState.rfDesigns).toEqual([]);
    expect(result.current.scenarioProjectState.rfCalculations).toEqual([]);

    await act(async () => {
      const archived = await result.current.archiveScenario(
        clonedScenarioId,
        result.current.revision,
      );
      expect(archived.ok).toBe(true);
    });
    expect(result.current.scenarios.find(({ id }) => id === clonedScenarioId)?.state).toBe(
      "archived",
    );

    await act(async () => {
      const restored = await result.current.updateScenario(
        clonedScenarioId,
        { state: "draft" },
        result.current.revision,
      );
      expect(restored.ok).toBe(true);
    });
    expect(result.current.scenarios.find(({ id }) => id === clonedScenarioId)?.state).toBe("draft");

    await act(async () => {
      await result.current.undo();
    });
    expect(result.current.scenarios.find(({ id }) => id === clonedScenarioId)?.state).toBe(
      "archived",
    );
  });

  it("reverts a single transaction through the domain path and reports typed conflicts", async () => {
    const { result } = renderCloudStore();
    let created: Awaited<ReturnType<typeof result.current.createScenario>> | undefined;
    await act(async () => {
      created = await result.current.createScenario("Throwaway", result.current.revision);
    });
    if (!created?.ok) throw new Error("Expected scenario creation to succeed");
    const targetTransactionId = created.transactionId;
    expect(result.current.scenarios).toHaveLength(2);

    // A clean single-transaction revert routes through revertTransaction and appends a
    // compensating transaction — the scenario is removed, nothing is erased from the ledger.
    let firstRevert: Awaited<ReturnType<typeof result.current.revertTransactionById>> | undefined;
    await act(async () => {
      firstRevert = await result.current.revertTransactionById(
        targetTransactionId,
        result.current.revision,
      );
    });
    expect(firstRevert?.ok).toBe(true);
    expect(result.current.scenarios).toHaveLength(1);

    // Reverting the same transaction again cannot honestly happen — its entity is already gone —
    // so the domain HistoryConflictError must surface as a typed conflict, never a silent no-op.
    let secondRevert: Awaited<ReturnType<typeof result.current.revertTransactionById>> | undefined;
    await act(async () => {
      secondRevert = await result.current.revertTransactionById(
        targetTransactionId,
        result.current.revision,
      );
    });
    expect(secondRevert).toMatchObject({ ok: false, kind: "conflict" });
  });

  it("names a revision without blocking Undo from reaching the preceding state change", async () => {
    const { result } = renderCloudStore();
    await act(async () => {
      const created = await result.current.createScenario("Experiment", result.current.revision);
      if (!created.ok) throw new Error(created.message);
    });
    await act(async () => {
      const named = await result.current.nameCurrentRevision(
        "Before retune",
        result.current.revision,
      );
      if (!named.ok) throw new Error(named.message);
    });
    expect(listNamedRevisions(result.current.ledger)).toHaveLength(1);
    expect(result.current.canUndo).toBe(true);

    await act(async () => {
      await result.current.undo();
    });
    expect(result.current.scenarios).toHaveLength(1);
    expect(listNamedRevisions(result.current.ledger)).toHaveLength(1);
  });

  it("refuses to revert the genesis project-creation transaction", async () => {
    const { result } = renderCloudStore();
    let response: Awaited<ReturnType<typeof result.current.revertTransactionById>> | undefined;
    await act(async () => {
      response = await result.current.revertTransactionById(
        DEMO_SEED_TRANSACTION,
        result.current.revision,
      );
    });
    expect(response).toMatchObject({ ok: false, kind: "error" });
    expect(response?.ok === false && response.message).toMatch(/cannot be reverted/);
  });

  it("blocks stale cross-scenario edits and import previews after a local scenario switch", async () => {
    const { result } = renderCloudStore();
    let cloneId = "";
    await act(async () => {
      const cloned = await result.current.cloneScenario(
        "baseline",
        "Alternative",
        result.current.revision,
      );
      if (!cloned.ok) throw new Error(cloned.message);
      cloneId = cloned.scenarioId;
      result.current.setActiveScenarioId(cloned.scenarioId);
    });

    const source = result.current.projectState.sites.find(({ id }) => id === "site-lookout");
    if (!source) throw new Error("Expected demonstration site");
    const staleMigration: ProjectCommand = {
      type: "put-entity",
      entityType: "site",
      entity: { ...source, scenarioId: cloneId, name: "Illicit move" },
    };
    let topologyResult:
      | Awaited<ReturnType<typeof result.current.applyTopologyCommands>>
      | undefined;
    await act(async () => {
      topologyResult = await result.current.applyTopologyCommands(
        [staleMigration],
        result.current.revision,
        "Move stale editor record",
      );
    });
    expect(topologyResult).toMatchObject({ ok: false });
    expect(topologyResult?.message).toContain("baseline");

    const importResult = await result.current.applyImportPreview(
      {} as never,
      "Apply stale preview",
      result.current.revision,
      undefined,
      "baseline",
    );
    expect(importResult).toMatchObject({ ok: false });
    expect(importResult.message).toContain("Preview the file again");
  });

  it("protects shared equipment referenced by archived scenarios", async () => {
    const { result } = renderCloudStore();
    let emptyScenarioId = "";
    await act(async () => {
      const created = await result.current.createScenario(
        "Empty working copy",
        result.current.revision,
      );
      if (!created.ok) throw new Error(created.message);
      emptyScenarioId = created.scenarioId;
    });
    await act(async () => {
      const archived = await result.current.archiveScenario("baseline", result.current.revision);
      if (!archived.ok) throw new Error(archived.message);
      result.current.setActiveScenarioId(emptyScenarioId);
    });
    const equipment = result.current.projectState.equipment.find(
      ({ id }) => id === "equipment:demo-11-lookout",
    );
    if (!equipment) throw new Error("Expected demonstration equipment");

    const response = await result.current.applyTopologyCommands(
      [
        {
          type: "put-entity",
          entityType: "equipment",
          entity: { ...equipment, displayName: "Changed shared binding" },
        },
      ],
      result.current.revision,
      "Change shared equipment",
    );
    expect(response).toMatchObject({ ok: false });
    expect(response.message).toContain("referenced by archived scenario");
  });

  it("restores a marked scenario as a new draft without resetting head or discarding later work", async () => {
    // This is the data-safety invariant of the restore workflow. Recovering historical work must
    // never be a rollback: the project head only advances, every record that already existed is
    // left byte-identical, and the recovered work arrives as a separate, editable draft.
    const { result } = renderCloudStore();
    const linkId = result.current.links[0]?.id;
    if (!linkId) throw new Error("Expected a demonstration RF link");
    await act(async () => {
      const recorded = await result.current.recordIdealFspl(linkId, result.current.revision);
      if (!recorded.ok) throw new Error(recorded.message);
    });
    let revisionId = "";
    await act(async () => {
      const named = await result.current.nameCurrentRevision(
        "Survey accepted",
        result.current.revision,
      );
      if (!named.ok) throw new Error(named.message);
      revisionId = named.revisionId;
    });
    // Work done after the marker. A restore that reset the project would destroy exactly this.
    await act(async () => {
      const created = await result.current.createScenario("Later work", result.current.revision);
      if (!created.ok) throw new Error(created.message);
    });
    const revisionBeforeRestore = result.current.revision;
    const baselineBefore = canonicalStringify(
      projectScenario(result.current.projectState, "baseline").state,
    );

    let restored:
      | Awaited<ReturnType<typeof result.current.restoreScenarioFromRevision>>
      | undefined;
    await act(async () => {
      restored = await result.current.restoreScenarioFromRevision(
        { revisionId, name: "Baseline restored" },
        result.current.revision,
      );
    });

    if (!restored?.ok) throw new Error(`Expected the restore to succeed: ${restored?.message}`);
    const restoredScenarioId = restored.scenarioId;
    expect(result.current.revision).toBe(revisionBeforeRestore + 1);
    expect(canonicalStringify(projectScenario(result.current.projectState, "baseline").state)).toBe(
      baselineBefore,
    );
    expect(result.current.scenarios.some(({ name }) => name === "Later work")).toBe(true);
    expect(
      result.current.projectState.scenarios.find(({ id }) => id === restoredScenarioId)?.state,
    ).toBe("draft");
    // RF evidence identifies source design and link IDs, so it stays where it was recorded and the
    // operator is told, in the same breath, that the restored scenario has to be recalculated.
    expect(restored.omittedEvidence.map(({ entityType }) => entityType).sort()).toEqual([
      "rfCalculation",
      "rfDesign",
    ]);
    expect(restored.message).toContain("recalculate RF in the restored scenario");
    expect(result.current.canUndo).toBe(true);
  });

  it("refuses a restore prepared against a revision the project has already left", async () => {
    // The dialog holds an expected revision while the operator reviews the plan. If anything
    // commits meanwhile, restoring against the stale revision would describe a project that no
    // longer exists — so it is refused with its own kind rather than quietly re-planned.
    const { result } = renderCloudStore();
    let revisionId = "";
    let staleRevision = 0;
    await act(async () => {
      const named = await result.current.nameCurrentRevision(
        "Survey accepted",
        result.current.revision,
      );
      if (!named.ok) throw new Error(named.message);
      revisionId = named.revisionId;
    });
    staleRevision = result.current.revision;
    await act(async () => {
      const created = await result.current.createScenario(
        "Concurrent work",
        result.current.revision,
      );
      if (!created.ok) throw new Error(created.message);
    });
    const revisionAfterConcurrentWork = result.current.revision;

    let response:
      | Awaited<ReturnType<typeof result.current.restoreScenarioFromRevision>>
      | undefined;
    await act(async () => {
      response = await result.current.restoreScenarioFromRevision(
        { revisionId, name: "Baseline restored" },
        staleRevision,
      );
    });

    expect(response).toMatchObject({ ok: false, kind: "stale-revision" });
    expect(result.current.revision).toBe(revisionAfterConcurrentWork);
    expect(result.current.scenarios.some(({ name }) => name === "Baseline restored")).toBe(false);
  });
});
