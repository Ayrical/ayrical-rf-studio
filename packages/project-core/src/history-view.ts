import type {
  EntityType,
  NamedRevision,
  ProjectEvent,
  ProjectLedger,
  RfCalculationRecord,
  Transaction,
} from "./domain.js";

/**
 * A read-only projection of the append-only ledger for audit/history surfaces. It derives only
 * what a viewer needs to understand *what a transaction did* and *whether it can still be walked* —
 * it never mutates the ledger and deliberately omits the integrity checksums, which authenticate the
 * full transaction, not this summary. Revert must still go through {@link revertTransaction}.
 */
export interface TransactionEntityImpact {
  entityType: EntityType | "project";
  created: number;
  updated: number;
  deleted: number;
}

/** One durable model invocation surfaced from an rfCalculation upsert (terrain/ITM/reliability). */
export interface TransactionModelRun {
  calculationId: string;
  rfLinkId: string;
  modelId: string;
  modelVersion: string;
  status: RfCalculationRecord["status"];
}

export interface TransactionHistoryEntry {
  id: string;
  actorId: string;
  actorType: Transaction["actorType"];
  occurredAt: string;
  baseRevision: number;
  committedRevision: number;
  reason?: string;
  /** Set when this transaction is a compensating revert of an earlier one. */
  revertsTransactionId?: string;
  /** Set when a later transaction reverted this one (the inverse of revertsTransactionId). */
  revertedByTransactionId?: string;
  eventCount: number;
  impacts: TransactionEntityImpact[];
  modelRuns: TransactionModelRun[];
  namedRevision?: NamedRevision;
}

function impactKey(event: ProjectEvent): EntityType | "project" | undefined {
  if (event.type === "revision.named") return undefined;
  return event.type === "project.updated" ? "project" : event.entityType;
}

function accumulate(
  impacts: Map<EntityType | "project", TransactionEntityImpact>,
  event: ProjectEvent,
): void {
  const key = impactKey(event);
  if (key === undefined) return;
  const impact = impacts.get(key) ?? { entityType: key, created: 0, updated: 0, deleted: 0 };
  if (event.type === "entity.deleted") impact.deleted += 1;
  else if (event.type === "entity.upserted") {
    if (event.before === undefined) impact.created += 1;
    else impact.updated += 1;
  } else impact.updated += 1;
  impacts.set(key, impact);
}

function modelRun(event: ProjectEvent): TransactionModelRun | undefined {
  if (event.type !== "entity.upserted" || event.entityType !== "rfCalculation") return undefined;
  const record = event.after as RfCalculationRecord;
  return {
    calculationId: record.id,
    rfLinkId: record.rfLinkId,
    modelId: record.model.id,
    modelVersion: record.model.version,
    status: record.status,
  };
}

/**
 * Projects the ledger transactions in chronological order. Callers that render newest-first (the
 * History panel) reverse the result. Pure: the input ledger is never mutated.
 */
export function selectTransactionHistory(ledger: ProjectLedger): TransactionHistoryEntry[] {
  const revertedBy = new Map<string, string>();
  for (const transaction of ledger.transactions) {
    if (transaction.revertsTransactionId)
      revertedBy.set(transaction.revertsTransactionId, transaction.id);
  }
  return ledger.transactions.map((transaction) => {
    const impacts = new Map<EntityType | "project", TransactionEntityImpact>();
    const modelRuns: TransactionModelRun[] = [];
    let namedRevision: NamedRevision | undefined;
    for (const event of transaction.events) {
      accumulate(impacts, event);
      if (event.type === "revision.named") namedRevision = event.revision;
      const run = modelRun(event);
      if (run) modelRuns.push(run);
    }
    const revertedByTransactionId = revertedBy.get(transaction.id);
    return {
      id: transaction.id,
      actorId: transaction.actorId,
      actorType: transaction.actorType,
      occurredAt: transaction.occurredAt,
      baseRevision: transaction.baseRevision,
      committedRevision: transaction.committedRevision,
      ...(transaction.reason === undefined ? {} : { reason: transaction.reason }),
      ...(transaction.revertsTransactionId === undefined
        ? {}
        : { revertsTransactionId: transaction.revertsTransactionId }),
      ...(revertedByTransactionId === undefined ? {} : { revertedByTransactionId }),
      eventCount: transaction.events.length,
      impacts: [...impacts.values()],
      modelRuns,
      ...(namedRevision === undefined ? {} : { namedRevision }),
    };
  });
}
