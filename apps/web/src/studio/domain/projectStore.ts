import type { ImportPreview } from "@ayrical-rf/import-core";
import type { ImportApplication } from "@ayrical-rf/import-project";
import {
  createNamedRevision as appendNamedRevision,
  commitTransaction,
  currentSnapshot,
  exportProjectJson,
  HistoryConflictError,
  type OmittedScenarioEvidence,
  type ProjectCommand,
  type ProjectEntity,
  type ProjectLedger,
  type ProjectState,
  type Provenance,
  planArchiveScenario,
  planCloneScenario,
  planCreateScenario,
  planMergeScenario,
  planUpdateScenario,
  projectScenario,
  revertTransaction,
  type ScenarioUpdatePatch,
} from "@ayrical-rf/project-core";
import {
  calculateStoredLinkFspl,
  reconcileRfRecordsForTopologyCommands,
} from "@ayrical-rf/rf-project";
import type { TerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { type CloudProjectStoreInput, cloudProjectSession } from "./cloudProjectSession";
import type { EngineeringModelAudit } from "./engineeringResults";
import { applyProjectImport } from "./importWorkflow";
import { calculationCommitOrder } from "./linkConfidence";
import type { ProjectSession } from "./projectSession";
import { createProjectView } from "./projectView";
import {
  planScenarioRestore,
  type RestoreFailureKind,
  type RestorePlanOutcome,
} from "./revisionRestore";
import {
  type RecordItmAttemptInput,
  recordEngineeringModelAttempts,
  recordItmAttempt,
  recordTerrainReference,
} from "./rfAudit";
import type { TopologyApplyResponse } from "./topologyEditor";

/** Preserved history marker in imported example ledgers; the web store never seeds a demo. */
export const DEMO_SEED_TRANSACTION = "transaction:demo-seed";

export type RecordIdealFsplResponse =
  | {
      ok: true;
      message: string;
      transactionId: string;
      designId: string;
      calculationId: string;
    }
  | { ok: false; message: string };

export type RecordDesktopRfResponse =
  | {
      ok: true;
      message: string;
      transactionId: string;
      designId: string;
      calculationIds: string[];
    }
  | { ok: false; message: string };

export type ScenarioMutationResponse =
  | { ok: true; message: string; transactionId: string; scenarioId: string }
  | { ok: false; message: string };

export type RevertTransactionResponse =
  | { ok: true; message: string; transactionId: string }
  /**
   * `conflict` carries the domain's typed HistoryConflictError message: the reverted transaction's
   * values changed since it was recorded, so a compensating transaction would be dishonest. Never a
   * silent no-op.
   */
  | { ok: false; kind: "conflict" | "error"; message: string };

export type NameRevisionResponse =
  | { ok: true; message: string; revisionId: string; transactionId: string }
  | { ok: false; kind: "conflict" | "error"; message: string };

/** What the History drawer asks for: a marker, an optional source, and the new scenario's name. */
export interface RestoreScenarioRequest {
  readonly revisionId: string;
  readonly sourceScenarioId?: string;
  readonly name: string;
}

export type RestoreScenarioResponse =
  | {
      ok: true;
      message: string;
      transactionId: string;
      scenarioId: string;
      /**
       * The RF evidence deliberately left in the source scenario. Carried on the response, not
       * only counted into a toast, so the caller can keep showing exactly what must be
       * recalculated in the restored scenario.
       */
      omittedEvidence: readonly OmittedScenarioEvidence[];
    }
  | { ok: false; kind: RestoreFailureKind; message: string };

function transactionId(prefix: string): string {
  const randomPart = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return `transaction:${prefix}:${randomPart}`;
}

function slugId(prefix: string, name: string, fallback: string): string {
  const slug =
    name
      .trim()
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "")
      .slice(0, 48) || fallback;
  const suffix = (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`).slice(
    0,
    12,
  );
  return `${prefix}:${slug}:${suffix}`;
}

function scenarioId(name: string): string {
  return slugId("scenario", name, "scenario");
}

function projectEntity(
  state: ProjectState,
  entityType: Exclude<ProjectCommand, { type: "update-project" }>["entityType"],
  entityId: string,
): ProjectEntity | undefined {
  switch (entityType) {
    case "scenario":
      return state.scenarios.find(({ id }) => id === entityId);
    case "site":
      return state.sites.find(({ id }) => id === entityId);
    case "equipment":
      return state.equipment.find(({ id }) => id === entityId);
    case "device":
      return state.devices.find(({ id }) => id === entityId);
    case "interface":
      return state.interfaces.find(({ id }) => id === entityId);
    case "ipPrefix":
      return state.ipPrefixes.find(({ id }) => id === entityId);
    case "ipAddress":
      return state.ipAddresses.find(({ id }) => id === entityId);
    case "rfLink":
      return state.rfLinks.find(({ id }) => id === entityId);
    case "rfDesign":
      return state.rfDesigns.find(({ id }) => id === entityId);
    case "pmpEvaluation":
      return state.pmpEvaluations?.find(({ id }) => id === entityId);
    case "rfCalculation":
      return state.rfCalculations.find(({ id }) => id === entityId);
  }
}

function entityScenarioId(
  state: ProjectState,
  entity: ProjectEntity | undefined,
): string | undefined {
  if (!entity || "catalogPin" in entity) return undefined;
  if ("scenarioId" in entity && typeof entity.scenarioId === "string") return entity.scenarioId;
  if ("deviceId" in entity && typeof entity.deviceId === "string") {
    return state.devices.find(({ id }) => id === entity.deviceId)?.scenarioId;
  }
  if ("interfaceId" in entity && typeof entity.interfaceId === "string") {
    const deviceId = state.interfaces.find(({ id }) => id === entity.interfaceId)?.deviceId;
    return state.devices.find(({ id }) => id === deviceId)?.scenarioId;
  }
  return undefined;
}

function topologyCommandScenarioIds(state: ProjectState, command: ProjectCommand): string[] {
  if (command.type === "update-project") return [];
  const before = projectEntity(
    state,
    command.entityType,
    command.type === "put-entity" ? command.entity.id : command.entityId,
  );
  const after = command.type === "put-entity" ? command.entity : undefined;
  return [
    ...new Set(
      [entityScenarioId(state, before), entityScenarioId(state, after)].filter(
        (value): value is string => value !== undefined,
      ),
    ),
  ];
}

function archivedScenarioEquipmentReferences(state: ProjectState, equipmentId: string): string[] {
  const archived = new Set(
    state.scenarios.filter(({ state: lifecycle }) => lifecycle === "archived").map(({ id }) => id),
  );
  const scenarioIds = new Set<string>();
  for (const device of state.devices) {
    if (device.equipmentId === equipmentId && archived.has(device.scenarioId))
      scenarioIds.add(device.scenarioId);
  }
  for (const link of state.rfLinks) {
    if (
      archived.has(link.scenarioId) &&
      (link.endpointA.antennaEquipmentId === equipmentId ||
        link.endpointB.antennaEquipmentId === equipmentId)
    )
      scenarioIds.add(link.scenarioId);
  }
  for (const design of state.rfDesigns) {
    if (
      archived.has(design.scenarioId) &&
      [
        design.endpointA.radio.equipmentId,
        design.endpointA.antenna.equipmentId,
        design.endpointB.radio.equipmentId,
        design.endpointB.antenna.equipmentId,
      ].includes(equipmentId)
    )
      scenarioIds.add(design.scenarioId);
  }
  for (const record of state.pmpEvaluations ?? []) {
    if (
      archived.has(record.scenarioId) &&
      [record.inputs.sector.ap, ...record.inputs.subscribers.map((s) => s.terminal)].some(
        (t) => t.antennaEquipmentId === equipmentId,
      )
    )
      scenarioIds.add(record.scenarioId);
  }
  return [...scenarioIds].sort();
}

function reversibleTransactions(ledger: ProjectLedger) {
  return ledger.transactions.filter(
    (transaction) =>
      transaction.id !== DEMO_SEED_TRANSACTION &&
      !transaction.events.some((event) => event.type === "revision.named"),
  );
}

export interface HistoryPosition {
  readonly undoTransactionIds: readonly string[];
  readonly redoTransactionIds: readonly string[];
}

/** Reconstructs the linear UI cursor without changing the append-only project ledger. */
export function historyPosition(ledger: ProjectLedger): HistoryPosition {
  const undoTransactionIds: string[] = [];
  const redoTransactionIds: string[] = [];
  for (const transaction of reversibleTransactions(ledger)) {
    const revertedId = transaction.revertsTransactionId;
    if (!revertedId) {
      undoTransactionIds.push(transaction.id);
      redoTransactionIds.length = 0;
      continue;
    }
    if (undoTransactionIds.at(-1) === revertedId) {
      undoTransactionIds.pop();
      redoTransactionIds.push(transaction.id);
      continue;
    }
    if (redoTransactionIds.at(-1) === revertedId) {
      redoTransactionIds.pop();
      undoTransactionIds.push(transaction.id);
      continue;
    }

    // A portable ledger may contain a non-linear compensating transaction made by
    // another client. Do not offer a misleading local history walk past that point.
    undoTransactionIds.length = 0;
    redoTransactionIds.length = 0;
  }
  return { undoTransactionIds, redoTransactionIds };
}

export function canUndo(ledger: ProjectLedger): boolean {
  return historyPosition(ledger).undoTransactionIds.length > 0;
}

export function canRedo(ledger: ProjectLedger): boolean {
  return historyPosition(ledger).redoTransactionIds.length > 0;
}

function reverseHistoryTransaction(
  ledger: ProjectLedger,
  targetTransactionId: string | undefined,
  direction: "undo" | "redo",
  occurredAt: string,
  actorId: string,
): ProjectLedger {
  if (!targetTransactionId) return ledger;
  return revertTransaction(ledger, targetTransactionId, {
    transactionId: transactionId(direction),
    actorId,
    actorType: "human",
    occurredAt,
    expectedRevision: currentSnapshot(ledger).revision,
    reason: direction === "undo" ? "Undo local change" : "Redo local change",
  });
}

export function undoLastTransaction(
  ledger: ProjectLedger,
  occurredAt: string,
  actorId: string,
): ProjectLedger {
  return reverseHistoryTransaction(
    ledger,
    historyPosition(ledger).undoTransactionIds.at(-1),
    "undo",
    occurredAt,
    actorId,
  );
}

/** @deprecated Use undoLastTransaction; retained for existing one-step undo callers. */
export const reverseLastTransaction = undoLastTransaction;

export function redoLastTransaction(
  ledger: ProjectLedger,
  occurredAt: string,
  actorId: string,
): ProjectLedger {
  return reverseHistoryTransaction(
    ledger,
    historyPosition(ledger).redoTransactionIds.at(-1),
    "redo",
    occurredAt,
    actorId,
  );
}

function commitBrowserTopologyCommands(
  ledger: ProjectLedger,
  commands: readonly ProjectCommand[],
  expectedRevision: number,
  reason: string,
  occurredAt: string,
  actorId: string,
) {
  const id = transactionId("web-edit");
  // Forms originate new manual provenance with the legacy placeholder. Attribute
  // only those new command values; never rewrite existing ledger history.
  const authored = commands.map((command) =>
    command.type === "put-entity" && command.entity.provenance.actorId === "user:local"
      ? ({
          ...command,
          entity: {
            ...command.entity,
            provenance: {
              ...command.entity.provenance,
              actorId,
              ...(command.entity.provenance.source === "Ayrical RF Studio desktop editor"
                ? { source: "Ayrical RF Studio web editor" }
                : {}),
            },
          },
        } as ProjectCommand)
      : command,
  );
  return {
    ledger: commitTransaction(ledger, reconcileRfRecordsForTopologyCommands(ledger, authored), {
      transactionId: id,
      actorId,
      actorType: "human",
      occurredAt,
      expectedRevision,
      reason: reason.trim(),
    }),
    transactionId: id,
  };
}

/**
 * A cloud project (the session is resolved from its authenticated scope), or any other
 * `ProjectSession` with the actor recorded on the transactions this browser creates.
 */
export type ProjectStoreInput =
  | CloudProjectStoreInput
  | { readonly session: ProjectSession; readonly actorId: string };

export function useProjectStore(input: ProjectStoreInput) {
  const provided = "session" in input ? input : undefined;
  const cloud = "session" in input ? undefined : input;
  const { initialLedger, cloudProjectId, orgId } = cloud ?? {};
  // Every transaction this store creates is attributed to this actor.
  const userId = provided ? provided.actorId : (cloud?.userId ?? "");
  const providedSession = provided?.session;
  const session = useMemo(() => {
    if (providedSession) return providedSession;
    if (!initialLedger || cloudProjectId === undefined || orgId === undefined)
      throw new Error("A cloud project store needs its ledger and authenticated scope");
    return cloudProjectSession({ initialLedger, cloudProjectId, userId, orgId });
  }, [providedSession, initialLedger, cloudProjectId, userId, orgId]);
  const { ledger, warning, pending, busy, pendingDraftSerialized } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const [activeScenarioId, setActiveScenarioId] = useState(
    () =>
      currentSnapshot(ledger).state.scenarios.find(({ state }) => state !== "archived")?.id ??
      currentSnapshot(ledger).state.scenarios[0]?.id ??
      "baseline",
  );
  const view = useMemo(
    () => createProjectView(ledger, activeScenarioId),
    [activeScenarioId, ledger],
  );
  const serializedProject = useMemo(() => exportProjectJson(ledger), [ledger]);
  const projectState = useMemo(() => currentSnapshot(ledger).state, [ledger]);
  const scenarioProjectState = useMemo(
    () => projectScenario(projectState, view.activeScenarioId).state,
    [projectState, view.activeScenarioId],
  );
  const rfCalculationCommitOrder = useMemo(() => calculationCommitOrder(ledger), [ledger]);
  const projectName = projectState.project.name;

  useEffect(() => {
    if (projectState.scenarios.some(({ id }) => id === activeScenarioId)) return;
    setActiveScenarioId(
      projectState.scenarios.find(({ state }) => state !== "archived")?.id ??
        projectState.scenarios[0]?.id ??
        "baseline",
    );
  }, [activeScenarioId, projectState.scenarios]);

  const undo = useCallback(async () => {
    try {
      if (!canUndo(ledger)) return { ok: false, message: "No change is available to undo" };
      await session.commit(undoLastTransaction(ledger, new Date().toISOString(), userId));
      return { ok: true, message: "Undo is recorded in project history." };
    } catch (error) {
      return { ok: false, message: session.reportError(error) };
    }
  }, [ledger, session, userId]);

  const redo = useCallback(async () => {
    try {
      if (!canRedo(ledger)) return { ok: false, message: "No change is available to redo" };
      await session.commit(redoLastTransaction(ledger, new Date().toISOString(), userId));
      return { ok: true, message: "Redo is recorded in project history." };
    } catch (error) {
      return { ok: false, message: session.reportError(error) };
    }
  }, [ledger, session, userId]);

  const revertTransactionById = useCallback(
    async (
      targetTransactionId: string,
      expectedRevision: number,
    ): Promise<RevertTransactionResponse> => {
      if (targetTransactionId === DEMO_SEED_TRANSACTION)
        return {
          ok: false,
          kind: "error",
          message:
            "The imported example's initial creation cannot be reverted. Delete the records you no longer need instead.",
        };
      const target = ledger.transactions.find(({ id }) => id === targetTransactionId);
      const label = target?.reason ?? targetTransactionId;
      const occurredAt = new Date().toISOString();
      const newTransactionId = transactionId("revert");
      try {
        const next = revertTransaction(ledger, targetTransactionId, {
          transactionId: newTransactionId,
          actorId: userId,
          actorType: "human",
          occurredAt,
          expectedRevision,
          reason: `Revert: ${label}`,
        });
        await session.commit(next);
        return {
          ok: true,
          message: `Reverted "${label}" with a compensating transaction. Undo reverses the revert.`,
          transactionId: newTransactionId,
        };
      } catch (error) {
        if (error instanceof HistoryConflictError) {
          return { ok: false, kind: "conflict", message: error.message };
        }
        return {
          ok: false,
          kind: "error",
          message:
            error instanceof Error
              ? error.message
              : "Could not revert the transaction. Review the current history and retry the revert.",
        };
      }
    },
    [ledger, session, userId],
  );

  const nameCurrentRevision = useCallback(
    async (name: string, expectedRevision: number): Promise<NameRevisionResponse> => {
      const occurredAt = new Date().toISOString();
      const markerTransactionId = transactionId("name-revision");
      try {
        const next = appendNamedRevision(
          ledger,
          { name, scenarioId: view.activeScenarioId },
          {
            transactionId: markerTransactionId,
            actorId: userId,
            actorType: "human",
            occurredAt,
            expectedRevision,
            reason: `Name revision ${name.trim()}`,
          },
        );
        const marker = next.transactions
          .at(-1)
          ?.events.find((event) => event.type === "revision.named");
        if (marker?.type !== "revision.named")
          throw new Error("Named revision transaction did not contain its marker");
        await session.commit(next);
        return {
          ok: true,
          message: `Named revision “${marker.revision.name}”. Future changes can be compared with this point.`,
          revisionId: marker.revision.id,
          transactionId: markerTransactionId,
        };
      } catch (error) {
        return {
          ok: false,
          kind: error instanceof HistoryConflictError ? "conflict" : "error",
          message:
            error instanceof Error
              ? error.message
              : "Could not name this revision. Review the name and try naming the revision again.",
        };
      }
    },
    [ledger, view.activeScenarioId, session, userId],
  );

  const applyImportPreview = useCallback(
    async (
      preview: ImportPreview,
      reason: string,
      expectedRevision: number,
      application?: ImportApplication,
      scenarioId = "baseline",
    ): Promise<{ ok: boolean; message: string; transactionId?: string }> => {
      try {
        if (scenarioId !== view.activeScenarioId) {
          throw new Error(
            `Import preview targets scenario '${scenarioId}', but '${view.activeScenarioId}' is active. Preview the file again in the active scenario.`,
          );
        }
        if (projectState.scenarios.find(({ id }) => id === scenarioId)?.state === "archived") {
          throw new Error(
            "Archived scenarios are inspectable but cannot be changed. Restore it to draft first.",
          );
        }
        const result = applyProjectImport(ledger, preview, {
          actorId: userId,
          expectedRevision,
          occurredAt: new Date().toISOString(),
          reason,
          scenarioId,
          transactionId: transactionId(`${preview.mapping.kind}-import`),
          ...(application === undefined ? {} : { application }),
        });
        await session.commit(result.ledger);
        return {
          ok: true,
          message: `Imported ${result.createdEntityIds.length} project record${result.createdEntityIds.length === 1 ? "" : "s"} in one transaction. Use Undo to reverse the entire import.`,
          transactionId: result.transaction.id,
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not apply the import. Review the preview and retry the import.",
        };
      }
    },
    [ledger, projectState.scenarios, view.activeScenarioId, session, userId],
  );

  const applyTopologyCommands = useCallback(
    async (
      commands: readonly ProjectCommand[],
      expectedRevision: number,
      reason: string,
    ): Promise<TopologyApplyResponse> => {
      try {
        for (const command of commands) {
          if (command.type !== "update-project" && command.entityType === "equipment") {
            const equipmentId =
              command.type === "put-entity" ? command.entity.id : command.entityId;
            const archivedReferences = archivedScenarioEquipmentReferences(
              projectState,
              equipmentId,
            );
            if (archivedReferences.length > 0) {
              throw new Error(
                `Shared equipment '${equipmentId}' is referenced by archived scenario${archivedReferences.length === 1 ? "" : "s"} ${archivedReferences.join(", ")}. Restore those scenarios to draft before changing the binding.`,
              );
            }
          }
          for (const ownerScenarioId of topologyCommandScenarioIds(projectState, command)) {
            if (ownerScenarioId !== view.activeScenarioId) {
              throw new Error(
                `Topology edits cannot change scenario '${ownerScenarioId}' while '${view.activeScenarioId}' is active.`,
              );
            }
            if (
              projectState.scenarios.find(({ id }) => id === ownerScenarioId)?.state === "archived"
            ) {
              throw new Error(
                "Archived scenarios are inspectable but cannot be changed. Restore it to draft first.",
              );
            }
          }
        }
        const result = commitBrowserTopologyCommands(
          ledger,
          commands,
          expectedRevision,
          reason,
          new Date().toISOString(),
          userId,
        );
        await session.commit(result.ledger);
        return {
          ok: true,
          message: `${reason}. Use Undo to reverse this change.`,
          transactionId: result.transactionId,
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not save the topology change. Review the form and try saving again.",
        };
      }
    },
    [ledger, projectState, view.activeScenarioId, session, userId],
  );

  const applyScenarioCommands = useCallback(
    async (
      scenarioId: string,
      commands: readonly ProjectCommand[],
      expectedRevision: number,
      reason: string,
      message: string,
    ): Promise<ScenarioMutationResponse> => {
      try {
        const result = commitBrowserTopologyCommands(
          ledger,
          commands,
          expectedRevision,
          reason,
          new Date().toISOString(),
          userId,
        );
        await session.commit(result.ledger);
        return { ok: true, message, transactionId: result.transactionId, scenarioId };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not save the scenario change. Review the current scenario and retry the change.",
        };
      }
    },
    [ledger, session, userId],
  );

  const mergeScenario = useCallback(
    async (request: {
      sourceScenarioId: string;
      targetScenarioId: string;
      previewToken: string;
    }) => {
      try {
        const commands = planMergeScenario(ledger, request, {
          method: "manual",
          actorId: userId,
          recordedAt: new Date().toISOString(),
        });
        const source = projectState.scenarios.find(
          ({ id }) => id === request.sourceScenarioId,
        )?.name;
        const target = projectState.scenarios.find(
          ({ id }) => id === request.targetScenarioId,
        )?.name;
        return applyScenarioCommands(
          request.targetScenarioId,
          commands,
          currentSnapshot(ledger).revision,
          `Apply reviewed alternative ${source} to ${target}`,
          `Applied ${source} to ${target}. Recalculate affected links. Use Undo in History to reverse this change.`,
        );
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not apply the alternative. Refresh the review and try again.",
        };
      }
    },
    [ledger, projectState.scenarios, applyScenarioCommands, userId],
  );

  const createScenario = useCallback(
    async (name: string, expectedRevision: number) => {
      const occurredAt = new Date().toISOString();
      const input = { id: scenarioId(name), name };
      const provenance: Provenance = {
        method: "manual",
        actorId: userId,
        recordedAt: occurredAt,
      };
      try {
        const commands = planCreateScenario(projectState, input, provenance);
        return applyScenarioCommands(
          input.id,
          commands,
          expectedRevision,
          `Create scenario ${input.name}`,
          `Created empty scenario ${input.name}. Use Undo to reverse this change.`,
        );
      } catch (error) {
        return {
          ok: false as const,
          message:
            error instanceof Error
              ? error.message
              : "Could not create scenario. Review the scenario details and try again.",
        };
      }
    },
    [applyScenarioCommands, projectState, userId],
  );

  const cloneScenario = useCallback(
    async (sourceScenarioId: string, name: string, expectedRevision: number) => {
      const occurredAt = new Date().toISOString();
      const target = { id: scenarioId(name), name };
      const provenance: Provenance = {
        method: "manual",
        actorId: userId,
        recordedAt: occurredAt,
        source: `Materialized clone of scenario ${sourceScenarioId}`,
      };
      try {
        const plan = planCloneScenario(projectState, { sourceScenarioId, target }, provenance);
        const omitted = plan.omittedEvidence.length;
        return applyScenarioCommands(
          target.id,
          plan.commands,
          expectedRevision,
          `Clone scenario ${sourceScenarioId} as ${target.name}`,
          `Cloned topology into ${target.name}.${
            omitted
              ? ` Retained ${omitted} RF evidence record${omitted === 1 ? "" : "s"} only in the source; recalculate the clone.`
              : ""
          } Use Undo to reverse this change.`,
        );
      } catch (error) {
        return {
          ok: false as const,
          message:
            error instanceof Error
              ? error.message
              : "Could not clone scenario. Select the source scenario and try cloning it again.",
        };
      }
    },
    [applyScenarioCommands, projectState, userId],
  );

  /**
   * Prepares a restore so the confirmation can show what it will and will not carry over. Nothing
   * is written; the target ID is minted here because it seeds every restored record's ID.
   */
  const planScenarioRestoreFromRevision = useCallback(
    (request: RestoreScenarioRequest, expectedRevision: number): RestorePlanOutcome =>
      planScenarioRestore(
        ledger,
        {
          revisionId: request.revisionId,
          ...(request.sourceScenarioId === undefined
            ? {}
            : { sourceScenarioId: request.sourceScenarioId }),
          targetId: scenarioId(request.name),
          targetName: request.name,
        },
        {
          method: "manual",
          actorId: userId,
          recordedAt: new Date().toISOString(),
          source: `Restored from named revision ${request.revisionId}`,
        },
        expectedRevision,
      ),
    [ledger, userId],
  );

  /**
   * Commits the restore as one ordinary topology transaction at the current head. The project head
   * only advances: no existing scenario is touched, and later work is never discarded.
   */
  const restoreScenarioFromRevision = useCallback(
    async (
      request: RestoreScenarioRequest,
      expectedRevision: number,
    ): Promise<RestoreScenarioResponse> => {
      const planned = planScenarioRestoreFromRevision(request, expectedRevision);
      if (!planned.ok) return planned;
      const { plan } = planned;
      const restoredName = request.name.trim();
      const omitted = plan.omittedEvidence.length;
      try {
        const result = commitBrowserTopologyCommands(
          ledger,
          plan.commands,
          expectedRevision,
          `Restore scenario ${plan.sourceScenarioId} from revision ${plan.namedRevision.name} as ${restoredName}`,
          new Date().toISOString(),
          userId,
        );
        await session.commit(result.ledger);
        return {
          ok: true,
          message: `Restored “${plan.namedRevision.name}” as the new draft scenario ${restoredName}. ${
            omitted
              ? `${omitted} RF evidence record${omitted === 1 ? "" : "s"} stayed in the source scenario; recalculate RF in the restored scenario.`
              : "No RF evidence was carried over; calculate RF in the restored scenario."
          } Nothing already in the project changed — use Undo to reverse this restore.`,
          transactionId: result.transactionId,
          scenarioId: plan.idMap.scenarioId,
          omittedEvidence: plan.omittedEvidence,
        };
      } catch (error) {
        if (error instanceof HistoryConflictError && error.kind === "revision")
          return {
            ok: false,
            kind: "stale-revision",
            message: `${error.message}. Review the newer history and start the restore again.`,
          };
        return {
          ok: false,
          kind: "error",
          message:
            error instanceof Error
              ? `${error.message}. Review the restore details and try again.`
              : "Could not restore the scenario. Review the restore details and try again.",
        };
      }
    },
    [ledger, planScenarioRestoreFromRevision, session, userId],
  );

  const updateScenario = useCallback(
    async (
      scenarioId: string,
      patch: ScenarioUpdatePatch,
      expectedRevision: number,
      note?: string,
    ) => {
      const occurredAt = new Date().toISOString();
      const trimmedNote = note?.trim() || undefined;
      const provenance: Provenance = {
        method: "manual",
        actorId: userId,
        recordedAt: occurredAt,
        ...(trimmedNote ? { notes: trimmedNote } : {}),
      };
      try {
        const commands = planUpdateScenario(projectState, scenarioId, patch, provenance);
        const label =
          projectState.scenarios.find(({ id }) => id === scenarioId)?.name ?? scenarioId;
        return applyScenarioCommands(
          scenarioId,
          commands,
          expectedRevision,
          `Update scenario ${label}${trimmedNote ? ` · ${trimmedNote}` : ""}`,
          `Updated scenario ${label}. Use Undo to reverse this change.`,
        );
      } catch (error) {
        return {
          ok: false as const,
          message:
            error instanceof Error
              ? error.message
              : "Could not update scenario. Review the scenario fields and retry the update.",
        };
      }
    },
    [applyScenarioCommands, projectState, userId],
  );

  const archiveScenario = useCallback(
    async (scenarioId: string, expectedRevision: number, note?: string) => {
      const occurredAt = new Date().toISOString();
      const trimmedNote = note?.trim() || undefined;
      const provenance: Provenance = {
        method: "manual",
        actorId: userId,
        recordedAt: occurredAt,
        ...(trimmedNote ? { notes: trimmedNote } : {}),
      };
      try {
        const commands = planArchiveScenario(projectState, scenarioId, provenance);
        const label =
          projectState.scenarios.find(({ id }) => id === scenarioId)?.name ?? scenarioId;
        return applyScenarioCommands(
          scenarioId,
          commands,
          expectedRevision,
          `Archive scenario ${label}${trimmedNote ? ` · ${trimmedNote}` : ""}`,
          `Archived scenario ${label}. Its records remain inspectable and Undo can restore it.`,
        );
      } catch (error) {
        return {
          ok: false as const,
          message:
            error instanceof Error
              ? error.message
              : "Could not archive scenario. Review the selected scenario and try again.",
        };
      }
    },
    [applyScenarioCommands, projectState, userId],
  );

  const recordIdealFspl = useCallback(
    async (rfLinkId: string, expectedRevision: number): Promise<RecordIdealFsplResponse> => {
      const occurredAt = new Date().toISOString();
      const idSuffix = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      const designId = `rf-design:web:${idSuffix}`;
      const calculationId = `rf-calculation:fspl:${idSuffix}`;
      try {
        const link = projectState.rfLinks.find(({ id }) => id === rfLinkId);
        if (
          link &&
          projectState.scenarios.find(({ id }) => id === link.scenarioId)?.state === "archived"
        ) {
          throw new Error(
            "Archived scenarios are inspectable but cannot record new calculations. Restore it to draft first.",
          );
        }
        const result = calculateStoredLinkFspl(
          ledger,
          {
            rfLinkId,
            designId,
            calculationId,
            designName: "Stored-link free-space baseline",
          },
          {
            transactionId: transactionId("record-fspl"),
            expectedRevision,
            occurredAt,
            reason: "Record ideal free-space baseline from stored RF link",
            actorId: userId,
            actorType: "human",
            provenanceSource: "Ayrical RF Studio web Results",
          },
        );
        await session.commit(result.ledger);
        return {
          ok: true,
          message:
            "Recorded an audited ideal free-space baseline in one reversible project transaction.",
          transactionId: result.transactionId,
          designId: result.design.id,
          calculationId: result.calculations[0]?.id ?? calculationId,
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not record the RF calculation. Retry the calculation from the profile tray.",
        };
      }
    },
    [ledger, projectState.rfLinks, projectState.scenarios, session, userId],
  );

  const recordTerrainPackage = useCallback(
    async (
      rfLinkId: string,
      terrain: TerrainProfilePackage,
      expectedRevision: number,
    ): Promise<RecordDesktopRfResponse> => {
      const occurredAt = new Date().toISOString();
      const idSuffix = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      try {
        const link = projectState.rfLinks.find(({ id }) => id === rfLinkId);
        if (!link) throw new Error(`RF link '${rfLinkId}' was not found`);
        if (projectState.scenarios.find(({ id }) => id === link.scenarioId)?.state === "archived") {
          throw new Error(
            "Archived scenarios are inspectable but cannot record terrain. Restore it to draft first.",
          );
        }
        const result = recordTerrainReference(
          ledger,
          {
            rfLinkId,
            designId: `rf-design:web-terrain:${idSuffix}`,
            terrain,
          },
          {
            transactionId: transactionId("record-terrain"),
            expectedRevision,
            occurredAt,
            reason: "Record verified terrain package for browser RF analysis",
            actorId: userId,
            actorType: "human",
            provenanceSource: "Ayrical RF Studio web terrain workflow",
          },
        );
        await session.commit(result.ledger);
        return {
          ok: true,
          message:
            "Recorded the verified terrain package in a reversible project transaction; the local terrain store remains a cache.",
          transactionId: result.transactionId,
          designId: result.design.id,
          calculationIds: [],
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not record the terrain package. Select the terrain source and try again.",
        };
      }
    },
    [ledger, projectState.rfLinks, projectState.scenarios, session, userId],
  );

  const recordItmCalculation = useCallback(
    async (
      input: Omit<RecordItmAttemptInput, "calculationId">,
      expectedRevision: number,
    ): Promise<RecordDesktopRfResponse> => {
      const occurredAt = new Date().toISOString();
      const idSuffix = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
      try {
        const result = recordItmAttempt(
          ledger,
          { ...input, calculationId: `rf-calculation:itm:${idSuffix}` },
          {
            transactionId: transactionId("record-itm"),
            expectedRevision,
            occurredAt,
            reason: "Record browser NTIA ITM point-to-point attempt",
            actorId: userId,
            actorType: "human",
            provenanceSource: "Ayrical RF Studio web browser ITM workflow",
          },
        );
        await session.commit(result.ledger);
        return {
          ok: true,
          message:
            result.calculations[0]?.status === "failed"
              ? "Recorded the failed browser ITM attempt with exact inputs and failure evidence."
              : "Recorded the browser ITM result with exact inputs and terrain evidence.",
          transactionId: result.transactionId,
          designId: result.design.id,
          calculationIds: result.calculations.map(({ id }) => id),
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not record the ITM attempt. Use Run ITM to try again.",
        };
      }
    },
    [ledger, session, userId],
  );

  const recordEngineeringCalculations = useCallback(
    async (
      designId: string,
      audits: readonly EngineeringModelAudit[],
      expectedRevision: number,
    ): Promise<RecordDesktopRfResponse> => {
      const occurredAt = new Date().toISOString();
      try {
        const result = recordEngineeringModelAttempts(ledger, designId, audits, {
          transactionId: transactionId("record-engineering-models"),
          expectedRevision,
          occurredAt,
          reason: "Record browser RF reliability model attempts",
          actorId: userId,
          actorType: "human",
          provenanceSource: "Ayrical RF Studio web Results",
        });
        await session.commit(result.ledger);
        return {
          ok: true,
          message: `Recorded ${result.calculations.length} browser RF model attempt${result.calculations.length === 1 ? "" : "s"} in one reversible transaction.`,
          transactionId: result.transactionId,
          designId: result.design.id,
          calculationIds: result.calculations.map(({ id }) => id),
        };
      } catch (error) {
        return {
          ok: false,
          message:
            error instanceof Error
              ? error.message
              : "Could not record the results. Retry from the Results view.",
        };
      }
    },
    [ledger, session, userId],
  );

  return {
    ...view,
    revision: currentSnapshot(ledger).revision,
    warning,
    pending,
    busy,
    pendingDraftSerialized,
    reconcilePending: session.reconcilePending,
    retryPending: session.retryPending,
    discardPending: session.discardPending,
    canUndo: canUndo(ledger),
    canRedo: canRedo(ledger),
    undo,
    redo,
    revertTransactionById,
    nameCurrentRevision,
    projectName,
    activeScenarioId: view.activeScenarioId,
    setActiveScenarioId,
    projectState,
    scenarioProjectState,
    rfCalculationCommitOrder,
    serializedProject,
    applyImportPreview,
    applyTopologyCommands,
    createScenario,
    cloneScenario,
    mergeScenario,
    planScenarioRestoreFromRevision,
    restoreScenarioFromRevision,
    updateScenario,
    archiveScenario,
    recordIdealFspl,
    recordTerrainPackage,
    recordItmCalculation,
    recordEngineeringCalculations,
  };
}
