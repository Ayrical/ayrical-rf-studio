import { type ImportPreview, prepareImportExclusions } from "@ayrical-rf/import-core";
import {
  type ImportApplication,
  ImportCollisionError,
  importApplicationIssues,
  importCommands,
} from "@ayrical-rf/import-project";
import {
  commitTransaction,
  currentSnapshot,
  currentState,
  HistoryConflictError,
  type ProjectCommand,
  type ProjectLedger,
  type Transaction,
} from "@ayrical-rf/project-core";

export class ProjectImportError extends Error {
  readonly conflictingIds: readonly string[];

  constructor(message: string, conflictingIds: readonly string[] = []) {
    super(message);
    this.name = "ProjectImportError";
    this.conflictingIds = conflictingIds;
  }
}

/** @deprecated Use ProjectImportError. */
export const SiteImportError = ProjectImportError;

export interface ApplyProjectImportOptions {
  actorId: string;
  expectedRevision: number;
  occurredAt: string;
  reason: string;
  scenarioId: string;
  transactionId: string;
  application?: ImportApplication;
}

export interface ApplyProjectImportResult {
  ledger: ProjectLedger;
  transaction: Transaction;
  createdEntityIds: readonly string[];
  createdByType: Readonly<Record<string, number>>;
}

export function projectImportIssues(
  preview: ImportPreview,
  state: ReturnType<typeof currentState>,
  scenarioId: string,
  application: ImportApplication | undefined,
): string[] {
  return importApplicationIssues(preview, state, scenarioId, application, {
    mode: "create-only",
  });
}

export function applyProjectImport(
  ledger: ProjectLedger,
  preview: ImportPreview,
  options: ApplyProjectImportOptions,
): ApplyProjectImportResult {
  const revision = currentSnapshot(ledger).revision;
  if (revision !== options.expectedRevision)
    throw new HistoryConflictError(
      `The project changed after preview. Preview revision ${options.expectedRevision}; current revision ${revision}.`,
    );
  if (!options.reason.trim()) throw new ProjectImportError("An import reason is required.");
  const prepared = prepareImportExclusions(
    preview,
    options.reason,
    options.application?.exclusions,
  );
  const state = currentState(ledger);
  let commands: ProjectCommand[];
  try {
    commands = importCommands(
      prepared.preview,
      state,
      options.scenarioId,
      options.application,
      { mode: "create-only" },
      options.actorId,
      options.occurredAt,
    );
  } catch (error) {
    throw new ProjectImportError(
      error instanceof Error ? error.message : "The import cannot be applied.",
      error instanceof ImportCollisionError ? error.collisions.map(({ entityId }) => entityId) : [],
    );
  }
  const next = commitTransaction(ledger, commands, {
    transactionId: options.transactionId,
    actorId: options.actorId,
    actorType: "human",
    occurredAt: options.occurredAt,
    expectedRevision: options.expectedRevision,
    reason: prepared.reason.trim(),
  });
  const transaction = next.transactions.at(-1);
  if (!transaction) throw new Error("Internal error: import transaction was not recorded.");
  const createdEntityIds = commands.flatMap((command) =>
    command.type === "put-entity" ? [command.entity.id] : [],
  );
  const createdByType: Record<string, number> = {};
  for (const command of commands) {
    if (command.type !== "put-entity") continue;
    createdByType[command.entityType] = (createdByType[command.entityType] ?? 0) + 1;
  }
  return { ledger: next, transaction, createdEntityIds, createdByType };
}

/** Compatibility wrapper for existing callers and tests. */
export function applySiteImport(
  ledger: ProjectLedger,
  preview: ImportPreview,
  options: Omit<ApplyProjectImportOptions, "application">,
): ApplyProjectImportResult & { createdSiteIds: readonly string[] } {
  const result = applyProjectImport(ledger, preview, { ...options, application: { kind: "site" } });
  return { ...result, createdSiteIds: result.createdEntityIds };
}
