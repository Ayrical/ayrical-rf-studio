import {
  canonicalStringify,
  commitTransaction,
  createEmptyProject,
  createNamedRevision,
  createProjectLedger,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  listNamedRevisions,
  type NamedRevision,
  type ProjectCommand,
  type ProjectLedger,
  type Provenance,
  planCreateScenario,
  projectScenario,
  scenarioCloneEntityId,
} from "@ayrical-rf/project-core";
import { describe, expect, it } from "vitest";
import {
  countNamedRevisionChanges,
  mapRestorePlanError,
  planScenarioRestore,
  previewNamedRevision,
  restoreSourceOptions,
} from "./revisionRestore";

const AT = "2026-07-22T12:00:00.000Z";
const provenance: Provenance = { method: "manual", actorId: "user:test", recordedAt: AT };

function site(id: string, name: string, scenarioId = "baseline", latitude = 40): ProjectCommand {
  return {
    type: "put-entity",
    entityType: "site",
    entity: {
      id,
      scenarioId,
      name,
      location: { latitude, longitude: -105 },
      tags: [],
      provenance,
    },
  };
}

function commit(ledger: ProjectLedger, commands: ProjectCommand[], id: string): ProjectLedger {
  return commitTransaction(ledger, commands, {
    transactionId: id,
    actorId: "user:test",
    actorType: "human",
    occurredAt: AT,
    expectedRevision: currentSnapshot(ledger).revision,
    reason: id,
  });
}

function mark(ledger: ProjectLedger, name: string, scenarioId?: string): ProjectLedger {
  return createNamedRevision(
    ledger,
    { name, ...(scenarioId === undefined ? {} : { scenarioId }) },
    {
      transactionId: `transaction:mark:${name}`,
      actorId: "user:test",
      actorType: "human",
      occurredAt: AT,
      expectedRevision: currentSnapshot(ledger).revision,
      reason: `Name revision ${name}`,
    },
  );
}

function emptyLedger(): ProjectLedger {
  return createProjectLedger(
    createEmptyProject({
      projectId: "project:restore",
      name: "Restore workflow",
      createdAt: AT,
      actorId: "user:test",
    }),
  );
}

/** Baseline holding two sites, marked, then one site added, one edited and one deleted. */
function markedThenEdited(): { ledger: ProjectLedger; marker: NamedRevision } {
  let ledger = commit(
    emptyLedger(),
    [site("site:a", "Alpha"), site("site:b", "Bravo")],
    "transaction:seed",
  );
  ledger = mark(ledger, "Survey accepted", "baseline");
  ledger = commit(
    ledger,
    [
      site("site:c", "Charlie"),
      site("site:a", "Alpha ridge", "baseline", 41),
      { type: "delete-entity", entityType: "site", entityId: "site:b" },
    ],
    "transaction:edit",
  );
  const marker = listNamedRevisions(ledger)[0];
  if (!marker) throw new Error("Expected the marker under test");
  return { ledger, marker };
}

function head(ledger: ProjectLedger): number {
  return currentSnapshot(ledger).revision;
}

function restoreTarget(overrides: Partial<Parameters<typeof planScenarioRestore>[1]> = {}) {
  return {
    revisionId: "unset",
    targetId: "scenario:restored",
    targetName: "Baseline restored",
    ...overrides,
  };
}

describe("named revision preview", () => {
  it("lists the individual records changed since a marker, not just how many", () => {
    // The first thin surface threw the change list away and showed a bare count, which cannot
    // answer the question the marker exists for: what actually moved since this point?
    const { ledger, marker } = markedThenEdited();

    const preview = previewNamedRevision(ledger, marker, head(ledger));

    expect(preview.status).toBe("ready");
    if (preview.status !== "ready") throw new Error("Expected a readable preview");
    expect(preview.counts).toEqual({ created: 1, updated: 1, deleted: 1 });
    expect(preview.changes.map(({ entityId, kind }) => `${kind} ${entityId}`)).toEqual([
      "updated site:a",
      "deleted site:b",
      "created site:c",
    ]);
    // A per-record entry has to say which fields moved, or it is still only a count.
    expect(preview.changes[0]?.changedPaths).toContain("/location/latitude");
  });

  it("says the entry list is a bounded prefix while the counts still cover every change", () => {
    // A truncated list that does not admit it is truncated is worse than no list: an engineer
    // would read "one change" and act on it. The counts stay exact so the two never disagree.
    const { ledger, marker } = markedThenEdited();

    const preview = previewNamedRevision(ledger, marker, head(ledger), {
      maxChanges: 1,
      maxPathsPerChange: 1,
    });

    if (preview.status !== "ready") throw new Error("Expected a readable preview");
    expect(preview.changes).toHaveLength(1);
    expect(preview.truncated).toBe(true);
    expect(preview.totalChangeCount).toBe(3);
    expect(preview.counts).toEqual({ created: 1, updated: 1, deleted: 1 });
    expect(preview.disclosure).toContain("the first 1 of 3 changes");
    expect(preview.disclosure).toContain("counts cover every change");
    expect(preview.pathsTruncatedCount).toBe(1);
    expect(preview.disclosure).toContain("first 1 changed field path");
  });

  it("keeps the marker list's counts exact under the cheapest possible bound", () => {
    // The list renders one line per marker; paying for a full change list per marker would be
    // wasted work, and would be wrong if it made the counts approximate.
    const { ledger, marker } = markedThenEdited();

    const summary = countNamedRevisionChanges(ledger, marker, head(ledger));
    const full = previewNamedRevision(ledger, marker, head(ledger));

    if (summary.status !== "ready" || full.status !== "ready")
      throw new Error("Expected both to be readable");
    expect(summary.counts).toEqual(full.counts);
    expect(summary.totalChangeCount).toBe(full.totalChangeCount);
  });

  it("explains that the marked scenario was deleted rather than shrugging at the comparison", () => {
    // The previous surface collapsed every failure into "no longer directly comparable", which
    // told the operator nothing about whether the work was recoverable. It is: this exact marker
    // is the thing that can restore it, and the message has to say so.
    let ledger = commit(
      emptyLedger(),
      planCreateScenario(
        currentState(emptyLedger()),
        { id: "scenario:alt", name: "Alt" },
        provenance,
      ),
      "transaction:alt",
    );
    ledger = commit(ledger, [site("site:alt", "Alt site", "scenario:alt")], "transaction:alt-site");
    ledger = mark(ledger, "Alt accepted", "scenario:alt");
    ledger = commit(
      ledger,
      [
        { type: "delete-entity", entityType: "site", entityId: "site:alt" },
        { type: "delete-entity", entityType: "scenario", entityId: "scenario:alt" },
      ],
      "transaction:drop-alt",
    );
    const marker = listNamedRevisions(ledger)[0];
    if (!marker) throw new Error("Expected the marker under test");

    const preview = previewNamedRevision(ledger, marker, head(ledger));

    expect(preview.status).toBe("unavailable");
    if (preview.status !== "unavailable") throw new Error("Expected an unavailable preview");
    expect(preview.reason).toBe("scenario-removed");
    expect(preview.message).toContain("no longer in this project");
    expect(preview.message).toContain("Restore it as a new scenario");

    // …and the restore it points at genuinely works, which is why the message may promise it.
    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id }),
      provenance,
      head(ledger),
    );
    expect(outcome.ok).toBe(true);
  });

  it("offers only the scenarios that existed when the marker was named", () => {
    // Restoring from a marker can only reach state the marker actually protects.
    let ledger = commit(emptyLedger(), [site("site:a", "Alpha")], "transaction:seed");
    ledger = mark(ledger, "Before alt");
    ledger = commit(
      ledger,
      planCreateScenario(currentState(ledger), { id: "scenario:alt", name: "Alt" }, provenance),
      "transaction:alt",
    );
    const marker = listNamedRevisions(ledger)[0];
    if (!marker) throw new Error("Expected the marker under test");

    expect(restoreSourceOptions(ledger, marker).map(({ id }) => id)).toEqual(["baseline"]);
  });
});

describe("restore planning outcomes", () => {
  it("refuses a restore prepared against a revision the project has already left", () => {
    // Restore is compare-and-swap like every other write. Planning against a stale head would
    // silently describe a project that no longer exists.
    const { ledger, marker } = markedThenEdited();

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id }),
      provenance,
      head(ledger) - 1,
    );

    expect(outcome).toMatchObject({ ok: false, kind: "stale-revision" });
    if (outcome.ok) throw new Error("Expected a stale-revision outcome");
    expect(outcome.message).toContain(`revision ${head(ledger)}`);
  });

  it("names a marker that is not in this project's history instead of failing generically", () => {
    const { ledger } = markedThenEdited();

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: "revision:not-here" }),
      provenance,
      head(ledger),
    );

    expect(outcome).toMatchObject({ ok: false, kind: "missing-revision" });
  });

  it("asks which scenario to restore when the marker covers the whole project", () => {
    // A project-wide marker carries no scenario, so the domain cannot guess one and neither may
    // the desktop: choosing silently would restore records the operator never selected.
    let ledger = commit(emptyLedger(), [site("site:a", "Alpha")], "transaction:seed");
    ledger = mark(ledger, "Project wide");
    const marker = listNamedRevisions(ledger)[0];
    if (!marker) throw new Error("Expected the marker under test");

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id }),
      provenance,
      head(ledger),
    );

    expect(outcome).toMatchObject({ ok: false, kind: "source-required" });
  });

  it("reports a source scenario whose metadata does not exist at the marked revision", () => {
    // The scenario exists now but did not then: there is genuinely nothing behind this marker to
    // restore, which is a different fact from a scenario that was deleted after being marked.
    let ledger = commit(emptyLedger(), [site("site:a", "Alpha")], "transaction:seed");
    ledger = mark(ledger, "Before alt");
    ledger = commit(
      ledger,
      planCreateScenario(currentState(ledger), { id: "scenario:alt", name: "Alt" }, provenance),
      "transaction:alt",
    );
    const marker = listNamedRevisions(ledger)[0];
    if (!marker) throw new Error("Expected the marker under test");

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id, sourceScenarioId: "scenario:alt" }),
      provenance,
      head(ledger),
    );

    expect(outcome).toMatchObject({ ok: false, kind: "missing-source-scenario" });
    if (outcome.ok) throw new Error("Expected a missing-source-scenario outcome");
    expect(outcome.message).toContain(`revision ${marker.projectRevision}`);
  });

  it("rejects a target name already in use, matching the domain's case-insensitive rule", () => {
    // The domain rejects the duplicate anyway; catching it here is what lets the dialog put the
    // problem next to the name field instead of failing at commit time.
    const { ledger, marker } = markedThenEdited();

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id, targetName: "  BASELINE  " }),
      provenance,
      head(ledger),
    );

    expect(outcome).toMatchObject({ ok: false, kind: "name-in-use" });
  });

  it("rejects a blank target name before planning any command", () => {
    const { ledger, marker } = markedThenEdited();

    expect(
      planScenarioRestore(
        ledger,
        restoreTarget({ revisionId: marker.id, targetName: "   " }),
        provenance,
        head(ledger),
      ),
    ).toMatchObject({ ok: false, kind: "invalid-name" });
  });

  it("reports a materialized clone-ID collision with the action that resolves it", () => {
    // Restored record IDs are a one-way checksum of the target scenario ID, so a collision is
    // only escapable by restoring under a different name — the message has to say that.
    let ledger = commit(emptyLedger(), [site("site:a", "Alpha")], "transaction:seed");
    ledger = mark(ledger, "Survey accepted", "baseline");
    const marker = listNamedRevisions(ledger)[0];
    if (!marker) throw new Error("Expected the marker under test");
    const collidingId = scenarioCloneEntityId("scenario:restored", "site", "site:a");
    ledger = commit(ledger, [site(collidingId, "Occupied")], "transaction:collide");

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id }),
      provenance,
      head(ledger),
    );

    expect(outcome).toMatchObject({ ok: false, kind: "clone-id-collision" });
    if (outcome.ok) throw new Error("Expected a clone-id-collision outcome");
    expect(outcome.message).toContain("restoring under a different name");
  });

  it("turns the domain's remaining throws into bounded, explained refusals", () => {
    // These two are reachable only past the domain's own 10,000-command clone limit or with a
    // corrupted marker. Both must still read as a refusal the operator can act on rather than an
    // unhandled throw in the dialog, so the taxonomy is exercised directly.
    expect(
      mapRestorePlanError(new Error("Scenario clone requires 10001 commands; limit is 10000")),
    ).toMatchObject({ ok: false, kind: "plan-too-large" });
    expect(
      mapRestorePlanError(
        new HistoryConflictError(
          "Named revision scenario checksum does not match history",
          "dependency",
        ),
      ),
    ).toMatchObject({ ok: false, kind: "marker-drift" });
    // Head drift raised from inside the domain must land on the same kind the pre-check uses.
    expect(
      mapRestorePlanError(new HistoryConflictError("Expected revision 3", "revision")),
    ).toMatchObject({ ok: false, kind: "stale-revision" });
    // Anything unrecognized still carries a message and an instruction, never an empty failure.
    const fallback = mapRestorePlanError("not an error");
    expect(fallback).toMatchObject({ ok: false, kind: "error" });
    if (fallback.ok) throw new Error("Expected a fallback failure");
    expect(fallback.message).toContain("try the restore again");
  });

  it("plans a restore that adds a draft scenario without touching the current project", () => {
    // The whole point of restore-as-a-scenario: the plan may only ever create. If it ever emitted
    // a delete or an update of an existing record, later work would be at risk.
    const { ledger, marker } = markedThenEdited();
    const before = canonicalStringify(currentState(ledger));

    const outcome = planScenarioRestore(
      ledger,
      restoreTarget({ revisionId: marker.id }),
      provenance,
      head(ledger),
    );

    if (!outcome.ok) throw new Error(`Expected a plan, got ${outcome.kind}: ${outcome.message}`);
    expect(outcome.plan.commands.every((command) => command.type === "put-entity")).toBe(true);
    const existingIds = new Set([
      ...currentState(ledger).sites.map(({ id }) => id),
      ...currentState(ledger).scenarios.map(({ id }) => id),
    ]);
    for (const command of outcome.plan.commands) {
      if (command.type === "put-entity") expect(existingIds.has(command.entity.id)).toBe(false);
    }
    // Planning is pure: nothing was written.
    expect(canonicalStringify(currentState(ledger))).toBe(before);
    // The marked state, not the current one: site:b was deleted after the marker and comes back.
    expect(
      outcome.plan.commands.some(
        (command) =>
          command.type === "put-entity" &&
          "name" in command.entity &&
          command.entity.name === "Bravo",
      ),
    ).toBe(true);
    expect(projectScenario(currentState(ledger), "baseline").state.sites).toHaveLength(2);
  });
});
