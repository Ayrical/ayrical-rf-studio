import {
  canonicalEqual,
  checksum,
  cloneJson,
  commitTransaction,
  currentSnapshot,
  currentState,
  type ProjectCommand,
  type ProjectEvent,
  type ProjectLedger,
  type Provenance,
  revertTransaction,
  scenarioCloneEntityId,
} from "@ayrical-rf/project-core";
import type {
  ConflictResolutionAuditTransport,
  ConflictResolutionJournalEntry,
  ConflictResolutionRecord,
  ConflictResolutionRequest,
  ConflictResolutionReversalRecord,
  ConflictResolutionReversalRequest,
  ConflictResolutionStrategy,
  ConflictResolutionTransitionIntent,
  DurableConflictOutboxStore,
  DurableOutboxSnapshot,
  DurableProjectLedgerStore,
  PendingChange,
  SyncConflict,
} from "./types.js";

export interface ConflictResolutionCapabilities {
  chooseRemote: true;
  reapplyLocal: true;
  preserveBothAsScenario: boolean;
  preserveBothUnsupportedReason?: string;
}

export function conflictResolutionCapabilities(
  pending: PendingChange,
): ConflictResolutionCapabilities {
  const supportedEntityTypes = pending.commands.every(
    (command) =>
      command.type === "put-entity" &&
      (command.entityType === "site" || command.entityType === "ipPrefix"),
  );
  const sourceScenarioIds = new Set(
    pending.commands.flatMap((command) =>
      command.type === "put-entity" &&
      (command.entityType === "site" || command.entityType === "ipPrefix")
        ? [command.entity.scenarioId]
        : [],
    ),
  );
  const supported = supportedEntityTypes && sourceScenarioIds.size === 1;
  return {
    chooseRemote: true,
    reapplyLocal: true,
    preserveBothAsScenario: supported,
    ...(supported
      ? {}
      : {
          preserveBothUnsupportedReason:
            "Preserve-both currently supports only site and IP-prefix upserts from one source scenario; dependent devices, interfaces, addresses, links, deletes, catalog records, scenarios, project metadata, and mixed-scenario changes require a graph-aware clone.",
        }),
  };
}

export interface ConflictResolutionPlan {
  ledger: ProjectLedger;
  record: ConflictResolutionRecord;
}

function requiredText(value: string, label: string): string {
  if (!value.trim()) throw new TypeError(`${label} must be a non-empty string`);
  return value;
}

function validateResolutionInput(
  pending: PendingChange,
  conflict: SyncConflict,
  request: ConflictResolutionRequest,
): void {
  requiredText(request.resolutionId, "resolutionId");
  requiredText(request.actorId, "actorId");
  if (!Number.isFinite(Date.parse(request.occurredAt)))
    throw new TypeError("occurredAt must be an ISO date-time");
  if (conflict.pendingTransactionId !== pending.localTransactionId)
    throw new Error("Conflict does not identify the supplied pending transaction");
  if (request.strategy !== "choose-remote") requiredText(request.transactionId, "transactionId");
}

function resolutionRecord(
  pending: PendingChange,
  conflict: SyncConflict,
  request: ConflictResolutionRequest,
  beforeRevision: number,
  afterRevision: number,
): ConflictResolutionRecord {
  return {
    type: "conflict.resolved",
    resolutionId: request.resolutionId,
    strategy: request.strategy,
    pendingChange: cloneJson(pending),
    conflict: cloneJson(conflict),
    actorId: request.actorId,
    actorType: request.actorType,
    occurredAt: request.occurredAt,
    projectRevisionBefore: beforeRevision,
    projectRevisionAfter: afterRevision,
    ...(request.strategy === "choose-remote"
      ? {}
      : { resolutionTransactionId: request.transactionId }),
    ...(request.strategy === "preserve-both-as-scenario" ? { scenarioId: request.scenarioId } : {}),
  };
}

function scenarioCommands(
  ledger: ProjectLedger,
  pending: PendingChange,
  request: Extract<ConflictResolutionRequest, { strategy: "preserve-both-as-scenario" }>,
): ProjectCommand[] {
  const capabilities = conflictResolutionCapabilities(pending);
  if (!capabilities.preserveBothAsScenario)
    throw new Error(capabilities.preserveBothUnsupportedReason);
  const state = currentState(ledger);
  requiredText(request.scenarioId, "scenarioId");
  requiredText(request.scenarioName, "scenarioName");
  if (state.scenarios.some(({ id }) => id === request.scenarioId))
    throw new Error(`Scenario '${request.scenarioId}' already exists`);
  const sourceScenarioId = pending.commands.flatMap((command) =>
    command.type === "put-entity" &&
    (command.entityType === "site" || command.entityType === "ipPrefix")
      ? [command.entity.scenarioId]
      : [],
  )[0];
  if (!sourceScenarioId) throw new Error("Preserve-both source scenario is unavailable");
  const provenance: Provenance = {
    method: "derived",
    actorId: request.actorId,
    recordedAt: request.occurredAt,
    source: `conflict-resolution:${request.resolutionId}`,
    notes: `Preserved local intent from ${pending.localTransactionId}`,
  };
  const commands: ProjectCommand[] = [
    {
      type: "put-entity",
      entityType: "scenario",
      entity: {
        id: request.scenarioId,
        name: request.scenarioName,
        description: `Preserved local alternative from conflict ${pending.localTransactionId}`,
        baseScenarioId: sourceScenarioId,
        state: "draft",
        provenance,
      },
    },
  ];
  for (const command of pending.commands) {
    if (command.type !== "put-entity") throw new Error("Unsupported scenario command");
    const clonedId = scenarioCloneEntityId(
      request.scenarioId,
      command.entityType,
      command.entity.id,
    );
    if (
      state.sites.some(({ id }) => id === clonedId) ||
      state.ipPrefixes.some(({ id }) => id === clonedId)
    )
      throw new Error(`Preserved entity '${clonedId}' already exists`);
    if (command.entityType === "site") {
      commands.push({
        type: "put-entity",
        entityType: "site",
        entity: {
          ...cloneJson(command.entity),
          id: clonedId,
          scenarioId: request.scenarioId,
          provenance,
        },
      });
    } else if (command.entityType === "ipPrefix") {
      commands.push({
        type: "put-entity",
        entityType: "ipPrefix",
        entity: {
          ...cloneJson(command.entity),
          id: clonedId,
          scenarioId: request.scenarioId,
          provenance,
        },
      });
    } else {
      throw new Error(capabilities.preserveBothUnsupportedReason);
    }
  }
  return commands;
}

export function planConflictResolution(
  ledger: ProjectLedger,
  pending: PendingChange,
  conflict: SyncConflict,
  request: ConflictResolutionRequest,
): ConflictResolutionPlan {
  validateResolutionInput(pending, conflict, request);
  const beforeRevision = currentSnapshot(ledger).revision;
  if (request.strategy === "choose-remote")
    return {
      ledger,
      record: resolutionRecord(pending, conflict, request, beforeRevision, beforeRevision),
    };
  const commands =
    request.strategy === "reapply-local"
      ? pending.commands
      : scenarioCommands(ledger, pending, request);
  const next = commitTransaction(ledger, commands, {
    transactionId: request.transactionId,
    actorId: request.actorId,
    actorType: request.actorType,
    occurredAt: request.occurredAt,
    expectedRevision: beforeRevision,
    reason:
      request.reason ??
      (request.strategy === "reapply-local"
        ? `Reapply local intent after conflict ${pending.localTransactionId}`
        : `Preserve local intent as scenario after conflict ${pending.localTransactionId}`),
  });
  return {
    ledger: next,
    record: resolutionRecord(
      pending,
      conflict,
      request,
      beforeRevision,
      currentSnapshot(next).revision,
    ),
  };
}

export interface CompletedConflictResolutionReversalPlan {
  status: "reversed";
  ledger: ProjectLedger;
  restoredPending: PendingChange;
  record: ConflictResolutionReversalRecord;
}

export interface ConflictResolutionReversalConflict {
  status: "conflict";
  conflict: {
    type: "conflict-resolution-reversal-conflict";
    resolutionId: string;
    targetTransactionId: string;
    message: string;
    /** Retained inverse intent suitable for review as a new compensating proposal. */
    proposedCommands: readonly ProjectCommand[];
  };
}

export type ConflictResolutionReversalPlan =
  | CompletedConflictResolutionReversalPlan
  | ConflictResolutionReversalConflict;

function inverseCommands(events: readonly ProjectEvent[]): ProjectCommand[] {
  return [...events].reverse().map((event) => {
    switch (event.type) {
      case "revision.named":
        throw new Error("Named revision markers are immutable and cannot become inverse intent");
      case "project.updated":
        return { type: "update-project", project: cloneJson(event.before) };
      case "entity.upserted":
        return event.before
          ? ({
              type: "put-entity",
              entityType: event.entityType,
              entity: cloneJson(event.before),
            } as ProjectCommand)
          : {
              type: "delete-entity",
              entityType: event.entityType,
              entityId: event.after.id,
            };
      case "entity.deleted":
        return {
          type: "put-entity",
          entityType: event.entityType,
          entity: cloneJson(event.before),
        } as ProjectCommand;
      default:
        throw new Error("Unsupported project event in retained inverse intent");
    }
  });
}

export function reverseConflictResolution(
  ledger: ProjectLedger,
  resolution: ConflictResolutionRecord,
  request: ConflictResolutionReversalRequest,
): ConflictResolutionReversalPlan {
  requiredText(request.reversalId, "reversalId");
  requiredText(request.actorId, "actorId");
  if (!Number.isFinite(Date.parse(request.occurredAt)))
    throw new TypeError("occurredAt must be an ISO date-time");
  const beforeRevision = currentSnapshot(ledger).revision;
  let next = ledger;
  if (resolution.resolutionTransactionId) {
    const transactionId = requiredText(request.transactionId ?? "", "transactionId");
    try {
      next = revertTransaction(ledger, resolution.resolutionTransactionId, {
        transactionId,
        actorId: request.actorId,
        actorType: request.actorType,
        occurredAt: request.occurredAt,
        expectedRevision: beforeRevision,
        reason: `Reverse conflict resolution ${resolution.resolutionId}`,
      });
    } catch (error) {
      const target = ledger.transactions.find(
        ({ id }) => id === resolution.resolutionTransactionId,
      );
      if (!target) throw error;
      return {
        status: "conflict",
        conflict: {
          type: "conflict-resolution-reversal-conflict",
          resolutionId: resolution.resolutionId,
          targetTransactionId: target.id,
          message: error instanceof Error ? error.message : "Resolution can no longer be reversed",
          proposedCommands: inverseCommands(target.events),
        },
      };
    }
  }
  const afterRevision = currentSnapshot(next).revision;
  const { preparedPush: _preparedPush, ...restored } = cloneJson(resolution.pendingChange);
  return {
    status: "reversed",
    ledger: next,
    restoredPending: {
      ...restored,
      cloudBaseRevision: afterRevision,
    },
    record: {
      type: "conflict.resolution-reversed",
      reversalId: request.reversalId,
      resolutionId: resolution.resolutionId,
      actorId: request.actorId,
      occurredAt: request.occurredAt,
      projectRevisionBefore: beforeRevision,
      projectRevisionAfter: afterRevision,
      ...(resolution.resolutionTransactionId
        ? { reversalTransactionId: request.transactionId }
        : {}),
    },
  };
}

function journal(snapshot: DurableOutboxSnapshot): readonly ConflictResolutionJournalEntry[] {
  return snapshot.journal ?? [];
}

export async function persistConflictResolution(
  store: DurableConflictOutboxStore,
  projectId: string,
  snapshot: DurableOutboxSnapshot,
  record: ConflictResolutionRecord,
): Promise<DurableOutboxSnapshot> {
  const matches = snapshot.pending.filter(
    ({ localTransactionId }) => localTransactionId === record.pendingChange.localTransactionId,
  );
  if (matches.length !== 1)
    throw new Error("Resolved pending transaction is not retained exactly once");
  if (!canonicalEqual(matches[0], record.pendingChange))
    throw new Error(
      "Resolved pending transaction content does not match the retained outbox entry",
    );
  if (
    journal(snapshot).some(
      (entry) => entry.type === "conflict.resolved" && entry.resolutionId === record.resolutionId,
    )
  )
    throw new Error(`Conflict resolution '${record.resolutionId}' already exists`);
  return store.appendJournalEntry(
    projectId,
    snapshot.generation,
    snapshot.pending.filter(
      ({ localTransactionId }) => localTransactionId !== record.pendingChange.localTransactionId,
    ),
    snapshot.journalHead ?? checksum(journal(snapshot)),
    record,
  );
}

export async function persistConflictResolutionReversal(
  store: DurableConflictOutboxStore,
  projectId: string,
  snapshot: DurableOutboxSnapshot,
  plan: CompletedConflictResolutionReversalPlan,
): Promise<DurableOutboxSnapshot> {
  if (
    snapshot.pending.some(
      ({ localTransactionId }) => localTransactionId === plan.restoredPending.localTransactionId,
    )
  )
    throw new Error("Reversed pending transaction is already retained");
  const entries = journal(snapshot);
  const resolution = entries.find(
    (entry) =>
      entry.type === "conflict.resolved" && entry.resolutionId === plan.record.resolutionId,
  );
  if (!resolution)
    throw new Error(`Conflict resolution '${plan.record.resolutionId}' was not found`);
  if (
    entries.some(
      (entry) =>
        entry.type === "conflict.resolution-reversed" &&
        entry.resolutionId === plan.record.resolutionId,
    )
  )
    throw new Error(`Conflict resolution '${plan.record.resolutionId}' is already reversed`);
  return store.appendJournalEntry(
    projectId,
    snapshot.generation,
    [...snapshot.pending, plan.restoredPending],
    snapshot.journalHead ?? checksum(entries),
    plan.record,
  );
}

function verifyLedgerTransition(
  ledger: ProjectLedger,
  intent: ConflictResolutionTransitionIntent,
): void {
  const revision = currentSnapshot(ledger).revision;
  if (revision !== intent.projectRevisionAfter)
    throw new Error(
      `Recovered ledger revision ${revision} does not match transition ${intent.transitionId}`,
    );
  const transactionId =
    intent.kind === "resolve"
      ? intent.record.resolutionTransactionId
      : intent.record.reversalTransactionId;
  if (transactionId && !ledger.transactions.some(({ id }) => id === transactionId))
    throw new Error(`Recovered transition transaction '${transactionId}' is missing`);
}

async function applyTransitionLedger(
  ledgerStore: DurableProjectLedgerStore,
  projectId: string,
  ledger: ProjectLedger,
  intent: ConflictResolutionTransitionIntent,
): Promise<void> {
  const revision = currentSnapshot(ledger).revision;
  if (revision === intent.projectRevisionAfter) {
    verifyLedgerTransition(ledger, intent);
    return;
  }
  if (revision !== intent.projectRevisionBefore)
    throw new Error(
      `Cannot recover transition '${intent.transitionId}' from project revision ${revision}`,
    );
  let plannedLedger: ProjectLedger;
  if (intent.kind === "resolve") {
    const planned = planConflictResolution(
      ledger,
      intent.record.pendingChange,
      intent.record.conflict,
      intent.request,
    );
    if (!canonicalEqual(planned.record, intent.record))
      throw new Error(`Transition '${intent.transitionId}' no longer produces its audit record`);
    plannedLedger = planned.ledger;
  } else {
    const planned = reverseConflictResolution(ledger, intent.resolution, intent.request);
    if (planned.status === "conflict")
      throw new Error(
        `Transition '${intent.transitionId}' reversal now conflicts: ${planned.conflict.message}`,
      );
    if (!canonicalEqual(planned.record, intent.record))
      throw new Error(`Transition '${intent.transitionId}' no longer produces its reversal record`);
    plannedLedger = planned.ledger;
  }
  await ledgerStore.replace(projectId, intent.projectRevisionBefore, plannedLedger);
}

export async function recoverConflictResolutionTransition(
  ledgerStore: DurableProjectLedgerStore,
  outboxStore: DurableConflictOutboxStore,
  projectId: string,
  auditTransport?: ConflictResolutionAuditTransport,
  signal?: AbortSignal,
): Promise<DurableOutboxSnapshot> {
  let snapshot = await outboxStore.load(projectId);
  const intent = snapshot.transition;
  if (!intent) return snapshot;
  const ledger = await ledgerStore.load(projectId);
  await applyTransitionLedger(ledgerStore, projectId, ledger, intent);
  if (intent.kind === "resolve" && auditTransport)
    await auditTransport.pushConflictResolutionAudit(projectId, intent.record, signal);
  snapshot = await outboxStore.completeTransition(
    projectId,
    snapshot.generation,
    intent.transitionId,
  );
  return snapshot;
}

export async function resolveConflictWithRecovery(
  ledgerStore: DurableProjectLedgerStore,
  outboxStore: DurableConflictOutboxStore,
  projectId: string,
  pending: PendingChange,
  conflict: SyncConflict,
  request: ConflictResolutionRequest,
  auditTransport?: ConflictResolutionAuditTransport,
  signal?: AbortSignal,
): Promise<{ plan: ConflictResolutionPlan; snapshot: DurableOutboxSnapshot }> {
  let snapshot = await recoverConflictResolutionTransition(
    ledgerStore,
    outboxStore,
    projectId,
    auditTransport,
    signal,
  );
  const ledger = await ledgerStore.load(projectId);
  const plan = planConflictResolution(ledger, pending, conflict, request);
  const intent: ConflictResolutionTransitionIntent = {
    kind: "resolve",
    transitionId: `resolve:${request.resolutionId}`,
    resolutionId: request.resolutionId,
    outboxGenerationBefore: snapshot.generation,
    projectRevisionBefore: plan.record.projectRevisionBefore,
    projectRevisionAfter: plan.record.projectRevisionAfter,
    pendingChecksumBefore: checksum(snapshot.pending),
    request: cloneJson(request),
    record: cloneJson(plan.record),
  };
  snapshot = await outboxStore.beginTransition(
    projectId,
    snapshot.generation,
    snapshot.journalHead ?? checksum(journal(snapshot)),
    intent,
  );
  await applyTransitionLedger(ledgerStore, projectId, ledger, intent);
  if (auditTransport)
    await auditTransport.pushConflictResolutionAudit(projectId, plan.record, signal);
  snapshot = await outboxStore.completeTransition(
    projectId,
    snapshot.generation,
    intent.transitionId,
  );
  return { plan, snapshot };
}

export async function reverseConflictResolutionWithRecovery(
  ledgerStore: DurableProjectLedgerStore,
  outboxStore: DurableConflictOutboxStore,
  projectId: string,
  resolution: ConflictResolutionRecord,
  request: ConflictResolutionReversalRequest,
): Promise<
  | {
      status: "reversed";
      plan: CompletedConflictResolutionReversalPlan;
      snapshot: DurableOutboxSnapshot;
    }
  | ConflictResolutionReversalConflict
> {
  let snapshot = await recoverConflictResolutionTransition(ledgerStore, outboxStore, projectId);
  const ledger = await ledgerStore.load(projectId);
  const plan = reverseConflictResolution(ledger, resolution, request);
  if (plan.status === "conflict") return plan;
  const intent: ConflictResolutionTransitionIntent = {
    kind: "reverse",
    transitionId: `reverse:${request.reversalId}`,
    resolutionId: resolution.resolutionId,
    outboxGenerationBefore: snapshot.generation,
    projectRevisionBefore: plan.record.projectRevisionBefore,
    projectRevisionAfter: plan.record.projectRevisionAfter,
    pendingChecksumBefore: checksum(snapshot.pending),
    resolution: cloneJson(resolution),
    request: cloneJson(request),
    record: cloneJson(plan.record),
  };
  snapshot = await outboxStore.beginTransition(
    projectId,
    snapshot.generation,
    snapshot.journalHead ?? checksum(journal(snapshot)),
    intent,
  );
  await applyTransitionLedger(ledgerStore, projectId, ledger, intent);
  snapshot = await outboxStore.completeTransition(
    projectId,
    snapshot.generation,
    intent.transitionId,
  );
  return { status: "reversed", plan, snapshot };
}

export function conflictResolutionIsActive(
  journalEntries: readonly ConflictResolutionJournalEntry[],
  resolutionId: string,
): boolean {
  return (
    journalEntries.some(
      (entry) => entry.type === "conflict.resolved" && entry.resolutionId === resolutionId,
    ) &&
    !journalEntries.some(
      (entry) =>
        entry.type === "conflict.resolution-reversed" && entry.resolutionId === resolutionId,
    )
  );
}

export function resolutionStrategyLabel(strategy: ConflictResolutionStrategy): string {
  switch (strategy) {
    case "choose-remote":
      return "Choose remote";
    case "reapply-local":
      return "Reapply local";
    case "preserve-both-as-scenario":
      return "Preserve both as scenario";
  }
}
