import {
  analyzeTransactionScenarioImpact,
  canonicalStringify,
  commitTransaction,
  currentReadState,
  currentSnapshot,
  HistoryConflictError,
  IMPLICIT_BASELINE_WRITE_WARNING,
  implicitScenarioWriteDecision,
  type ProjectCommand,
  type ProjectEvent,
  type ProjectLedger,
  structuralScenarioMutationBlock,
} from "@ayrical-rf/project-core";
import {
  assertAuthorized,
  assertProjectScope,
  type ConnectionScope,
  effectFeaturesForMutatingTool,
  type FeatureGroup,
} from "./policy.js";
import type { ProjectRepository } from "./repository.js";
import { currentRequestSignal, throwIfRequestAborted } from "./request-context.js";
import {
  assertBoundedText,
  assertScenarioWritable,
  digest,
  transactionNamespace,
  writeResponse,
} from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { WriteEnvelope, WriteResult } from "./service-types.js";

export type ScenarioWriteTargetDecision =
  | { kind: "allowed"; scenarioId: string; warning?: string }
  | {
      kind: "refused";
      message: string;
      reasons: Array<
        | { kind: "create_or_clone_scenario" }
        | { kind: "explicit_baseline_required"; scenario_ref: "baseline" }
        | { kind: "owned_scenario_required"; actor_id: string }
        | { kind: "unscoped_connection_required" }
      >;
    };

export function scenarioWriteTargetDecision(
  scope: ConnectionScope,
  state: ReturnType<typeof currentReadState>,
  requestedScenarioRef?: string,
): ScenarioWriteTargetDecision {
  if (scope.scenarioMode === "branch") {
    const scenario = state.scenarios.find(({ id }) => id === requestedScenarioRef);
    if (
      requestedScenarioRef !== undefined &&
      requestedScenarioRef !== "baseline" &&
      scenario?.provenance.actorId === scope.actorId
    ) {
      return { kind: "allowed", scenarioId: requestedScenarioRef };
    }
    return {
      kind: "refused",
      message: `Branch mode requires scenario_ref to name a non-baseline scenario created by actor '${scope.actorId}'. Create or clone your own scenario and write there, or reconnect without --scenario-mode branch.`,
      reasons: [
        { kind: "owned_scenario_required", actor_id: scope.actorId },
        { kind: "unscoped_connection_required" },
      ],
    };
  }
  if (requestedScenarioRef !== undefined) {
    return { kind: "allowed", scenarioId: requestedScenarioRef };
  }
  const implicitDecision = implicitScenarioWriteDecision(state);
  if (implicitDecision.kind === "baseline") {
    return {
      kind: "allowed",
      scenarioId: implicitDecision.scenarioId,
      warning: implicitDecision.warning,
    };
  }
  return {
    kind: "refused",
    message:
      'This project has multiple scenarios. Create or clone a scenario and write there, or pass scenario_ref: "baseline" to edit main deliberately.',
    reasons: [
      { kind: "create_or_clone_scenario" },
      { kind: "explicit_baseline_required", scenario_ref: "baseline" },
    ],
  };
}

export class ServiceContext {
  readonly repository: ProjectRepository;
  readonly scope: ConnectionScope;
  readonly actorType: "human" | "agent" | "system";
  readonly provenanceMethod: "manual" | "agent";
  readonly provenanceSource: string;
  readonly #now: () => string;

  constructor(
    repository: ProjectRepository,
    scope: ConnectionScope,
    options: {
      now?: () => string;
      actorType?: "human" | "agent" | "system";
      provenanceMethod?: "manual" | "agent";
      provenanceSource?: string;
    } = {},
  ) {
    assertBoundedText(scope.actorId, "actorId", 256);
    this.repository = repository;
    this.scope = scope;
    this.actorType = options.actorType ?? "agent";
    this.provenanceMethod = options.provenanceMethod ?? "agent";
    this.provenanceSource = options.provenanceSource ?? "Ayrical RF Studio MCP durable RF workflow";
    assertBoundedText(this.provenanceSource, "provenanceSource", 2_000);
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async load(feature: FeatureGroup, mutation = false): Promise<ProjectLedger> {
    const signal = currentRequestSignal();
    throwIfRequestAborted(signal);
    assertAuthorized(this.scope, feature, mutation);
    const ledger = await this.repository.load();
    throwIfRequestAborted(signal);
    assertProjectScope(this.scope, currentReadState(ledger).project.id);
    return ledger;
  }

  async write(
    feature: FeatureGroup,
    tool: string,
    envelope: WriteEnvelope,
    semanticInput: unknown,
    build: (ledger: ProjectLedger, occurredAt: string) => ProjectLedger,
    options: { scenarioWrite?: { scenarioRef: string | undefined } } = {},
  ): Promise<WriteResult> {
    const signal = currentRequestSignal();
    throwIfRequestAborted(signal);
    assertBoundedText(envelope.idempotency_key, "idempotency_key", 256);
    assertBoundedText(envelope.reason, "reason", 2_000);
    if (!Number.isSafeInteger(envelope.expected_revision) || envelope.expected_revision < 0) {
      throw new McpServiceError(
        "validation_failed",
        "expected_revision must be a non-negative safe integer",
      );
    }
    const effectFeatures = effectFeaturesForMutatingTool(tool);
    if (!effectFeatures.includes(feature)) {
      throw new McpServiceError(
        "validation_failed",
        `Mutating tool '${tool}' must include its handler feature '${feature}' in its effect-feature contract`,
      );
    }
    assertAuthorized(this.scope, "history", false);
    for (const effectFeature of effectFeatures) assertAuthorized(this.scope, effectFeature, true);
    const loaded = this.repository.loadForUpdate
      ? await this.repository.loadForUpdate()
      : { ledger: await this.repository.load() };
    throwIfRequestAborted(signal);
    const { ledger } = loaded;
    assertProjectScope(this.scope, currentReadState(ledger).project.id);
    if (
      this.scope.scenarioRef !== undefined &&
      (feature === "topology" || feature === "imports" || feature === "rf") &&
      currentReadState(ledger).scenarios.some(({ id }) => id === this.scope.scenarioRef)
    ) {
      assertScenarioWritable(currentReadState(ledger), this.scope.scenarioRef);
    }
    const projectId = currentReadState(ledger).project.id;
    const namespace = transactionNamespace(projectId, envelope.idempotency_key);
    const fingerprint = digest(
      canonicalStringify({ tool, reason: envelope.reason, semanticInput }),
    ).slice(0, 32);
    const transactionId = `${namespace}${fingerprint}`;
    const prior = ledger.transactions.find((transaction) => transaction.id.startsWith(namespace));
    if (prior) {
      if (prior.id !== transactionId) {
        throw new HistoryConflictError(
          "idempotency_key was already used with a different operation or payload",
          "idempotency",
        );
      }
      assertBranchTransactionWritable(this.scope, ledger, prior);
      return writeResponse(
        prior,
        ledger,
        true,
        implicitScenarioWarnings(this.scope, ledger, options, true),
      );
    }
    const responseWarnings = implicitScenarioWarnings(this.scope, ledger, options);
    const actualRevision = currentSnapshot(ledger).revision;
    if (actualRevision !== envelope.expected_revision) {
      throw new HistoryConflictError(
        `Expected revision ${envelope.expected_revision}, but current revision is ${actualRevision}`,
        "revision",
      );
    }
    const occurredAt = this.#now();
    const next = build(ledger, occurredAt);
    throwIfRequestAborted(signal);
    const transaction = next.transactions.find((candidate) => candidate.id === transactionId);
    if (!transaction) throw new Error("Internal error: write did not create its audit transaction");
    assertBranchTransactionWritable(this.scope, next, transaction);
    try {
      await this.repository.save(next, actualRevision, loaded.contentSha256, signal);
    } catch (error) {
      if (!(error instanceof HistoryConflictError)) throw error;
      const latest = await this.repository.load();
      assertProjectScope(this.scope, currentReadState(latest).project.id);
      const concurrentPrior = latest.transactions.find((candidate) =>
        candidate.id.startsWith(namespace),
      );
      if (concurrentPrior?.id === transactionId) {
        assertBranchTransactionWritable(this.scope, latest, concurrentPrior);
        return writeResponse(concurrentPrior, latest, true, responseWarnings);
      }
      if (concurrentPrior) {
        throw new HistoryConflictError(
          "idempotency_key was concurrently used with a different operation or payload",
          "idempotency",
        );
      }
      throw error;
    }
    return writeResponse(transaction, next, false, responseWarnings);
  }

  commitEntity(
    ledger: ProjectLedger,
    envelope: WriteEnvelope,
    tool: string,
    semanticInput: unknown,
    occurredAt: string,
    command: ProjectCommand,
  ): ProjectLedger {
    return commitTransaction(ledger, [command], {
      transactionId: this.transactionId(ledger, envelope, tool, semanticInput),
      actorId: this.scope.actorId,
      actorType: this.actorType,
      occurredAt,
      expectedRevision: envelope.expected_revision,
      reason: envelope.reason,
    });
  }

  transactionId(
    ledger: ProjectLedger,
    envelope: WriteEnvelope,
    tool: string,
    semanticInput: unknown,
  ): string {
    const projectId = currentReadState(ledger).project.id;
    return `${transactionNamespace(projectId, envelope.idempotency_key)}${digest(
      canonicalStringify({ tool, reason: envelope.reason, semanticInput }),
    ).slice(0, 32)}`;
  }
}

function implicitScenarioWarnings(
  scope: ConnectionScope,
  ledger: ProjectLedger,
  options: { scenarioWrite?: { scenarioRef: string | undefined } },
  idempotentReplay = false,
): string[] {
  const scenarioWrite = options.scenarioWrite;
  if (!scenarioWrite) return [];
  if (idempotentReplay && scenarioWrite.scenarioRef === undefined) {
    return [IMPLICIT_BASELINE_WRITE_WARNING];
  }
  const decision = scenarioWriteTargetDecision(
    scope,
    currentReadState(ledger),
    scenarioWrite.scenarioRef,
  );
  if (decision.kind === "refused") {
    throw new McpServiceError("scenario_required", decision.message, {
      reasons: decision.reasons,
    });
  }
  return decision.warning === undefined ? [] : [decision.warning];
}

function assertBranchTransactionWritable(
  scope: ConnectionScope,
  ledger: ProjectLedger,
  transaction: ProjectLedger["transactions"][number],
): void {
  if (scope.scenarioMode !== "branch") return;
  const state = currentReadState(ledger);
  const impact = analyzeTransactionScenarioImpact(state, transaction);
  const structuralBlock = structuralScenarioMutationBlock(impact.events);
  if (structuralBlock) {
    const event = transaction.events[structuralBlock.event.eventIndex];
    if (!event) throw new Error("Internal error: scenario impact refers to a missing event");
    throw branchTransactionRefusal(scope, event, `the event is ${structuralBlock.mutationBlock}`);
  }
  for (const eventImpact of impact.events) {
    for (const scenarioId of eventImpact.scenarioIds) {
      if (
        scenarioId !== "baseline" &&
        scenarioCreatorActorId(state, transaction, scenarioId) === scope.actorId
      ) {
        continue;
      }
      const event = transaction.events[eventImpact.eventIndex];
      if (!event) throw new Error("Internal error: scenario impact refers to a missing event");
      throw branchTransactionRefusal(scope, event, `scenario '${scenarioId}' is not actor-owned`);
    }
  }
}

function branchTransactionRefusal(
  scope: ConnectionScope,
  event: ProjectEvent,
  detail: string,
): McpServiceError {
  const eventKind =
    event.type === "entity.upserted" || event.type === "entity.deleted"
      ? `${event.type}:${event.entityType}`
      : event.type;
  return new McpServiceError(
    "scenario_required",
    `Branch mode refused event '${eventKind}' because ${detail}; branch connections write only inside scenarios this actor created. Create or clone your own scenario and write there, or reconnect without --scenario-mode branch.`,
    {
      reasons: [
        { kind: "owned_scenario_required", actor_id: scope.actorId },
        { kind: "unscoped_connection_required" },
      ],
    },
  );
}

function scenarioCreatorActorId(
  state: ReturnType<typeof currentReadState>,
  transaction: ProjectLedger["transactions"][number],
  scenarioId: string,
): string | undefined {
  const current = state.scenarios.find(({ id }) => id === scenarioId);
  if (current) return current.provenance.actorId;
  for (const event of transaction.events) {
    if (
      (event.type !== "entity.upserted" && event.type !== "entity.deleted") ||
      event.entityType !== "scenario"
    ) {
      continue;
    }
    const scenario = event.type === "entity.deleted" ? event.before : event.after;
    if (scenario.id === scenarioId) return scenario.provenance.actorId;
  }
  return undefined;
}
