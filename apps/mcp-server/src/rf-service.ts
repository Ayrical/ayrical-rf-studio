import {
  cloneJson,
  currentSnapshot,
  currentState,
  effectiveRfCalculation as effectiveCalculation,
  type JsonValue,
  type RfCalculationRecord,
  type RfDataReference,
  type RfDesignRecord,
  type RfMissingInput,
  type RfModelIdentity,
  rfDependencyFingerprint,
  unresolvedRfLinkInputs,
} from "@ayrical-rf/project-core";
import {
  analyzeTerrainProfile,
  calculateFreeSpacePathLoss,
  calculateGaseousSpecificAttenuation,
  calculateGeodesic,
  calculateLinkBudget,
  calculateTerrestrialGaseousAttenuation,
  type DataProvenance,
  evaluateAverageTerrainDiffractionLoss,
  evaluateCoverage,
  evaluateMultipathNonSelectiveOutage,
  evaluatePropagationOutage,
  evaluateRainPathAttenuation,
  evaluateTerrestrialStatisticalClutterLoss,
  PROPAGATION_OUTAGE_MODEL,
  RfValidationError,
  sweepTerrainProfileHeights,
} from "@ayrical-rf/rf-core";
import {
  calculateStoredLinkFspl,
  createRfDesignRecord,
  type RfDesignPatchValue,
  type RfModelAttempt,
  recordRfModelCalculation,
  updateRfDesignRecord,
} from "@ayrical-rf/rf-project";
import {
  parseTerrainProfilePackage,
  requireCompleteTerrainProfile,
  type TerrainProfilePackage,
} from "@ayrical-rf/terrain-core";
import { type CalculateItmInput, prepareItmCalculation, runItmAttempt } from "./itm-calculation.js";
import { getItmEngineCapability, ITM_MODEL } from "./itm-native.js";
import { type MutatingToolName, scopedScenario } from "./policy.js";
import { propagationDesignConflicts } from "./propagation-outage-binding.js";
import { assertScenarioWritable } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type {
  AnalyzeTerrainPackageInput,
  CalculateAverageTerrainDiffractionInput,
  CalculateGaseousAttenuationInput,
  CalculateLinkInput,
  CalculateMultipathOutageInput,
  CalculatePropagationOutageInput,
  CalculateRainAttenuationInput,
  CalculateTerrestrialClutterInput,
  CalculationInputProvenance,
  EvaluateCoverageInput,
  PersistScalarLinkBudgetInput,
  PersistStoredLinkFsplInput,
  RfCalculationWriteResult,
  RfDataReferenceInput,
  RfDesignCreateInput,
  RfDesignPatchInput,
  SweepTerrainHeightsInput,
  WriteEnvelope,
  WriteResult,
} from "./service-types.js";
import { TerrainPackageHandleStore } from "./terrain-handle-store.js";
import { requiredRfLink, requiredSite } from "./topology-validation.js";

function calculationProvenance(values: readonly CalculationInputProvenance[]): DataProvenance[] {
  return values.map((value) => ({
    sourceId: value.source_id,
    sourceType: value.source_type,
    name: value.name,
    ...(value.version === undefined ? {} : { version: value.version }),
    ...(value.uri === undefined ? {} : { uri: value.uri }),
    ...(value.retrieved_at === undefined ? {} : { retrievedAt: value.retrieved_at }),
    ...(value.license === undefined ? {} : { license: value.license }),
    ...(value.checksum === undefined ? {} : { checksum: value.checksum }),
    ...(value.resolution_m === undefined ? {} : { resolutionMeters: value.resolution_m }),
    ...(value.notes === undefined ? {} : { notes: value.notes }),
  }));
}

const RF_CORE_IMPLEMENTATION = "@ayrical-rf/rf-core@0.1.0";
const SCALAR_LINK_BUDGET_MODEL = {
  id: "scalar-link-budget",
  version: "1.0.0",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;

const GASEOUS_SPECIFIC_MODEL = {
  id: "itu-r-p676-13-specific-gaseous-attenuation",
  version: "P.676-13:2022-08/annex-1/equations-1-9",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;
const GASEOUS_PATH_MODEL = {
  id: "itu-r-p676-13-terrestrial-gaseous-attenuation",
  version: "P.676-13:2022-08/annex-1/equations-1-10",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;
const RAIN_MODEL = {
  id: "itu-r-p530-19-liquid-rain-path-attenuation",
  version: "P.530-19:2025-09/section-2.4.1/equations-32-36+P.838-3",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;
const MULTIPATH_MODEL = {
  id: "itu-r-p530-19-multipath-non-selective-outage",
  version: "P.530-19:2025-09/sections-2.3.1,2.3.2,2.3.6/equations-5-18,28",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;
const DIFFRACTION_MODEL = {
  id: "itu-r-p530-19-average-terrain-diffraction",
  version: "P.530-19:2025-09/section-2.2.1/equations-2-3",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;
const CLUTTER_MODEL = {
  id: "itu-r-p2108-1-terrestrial-statistical-clutter",
  version: "P.2108-1:2021-09/section-3.2/equations-3-6",
  implementation: RF_CORE_IMPLEMENTATION,
} as const;

function requiredDesign(state: ReturnType<typeof currentState>, designId: string): RfDesignRecord {
  const design = state.rfDesigns.find(({ id }) => id === designId);
  if (!design) throw new McpServiceError("not_found", `RF design '${designId}' was not found`);
  return design;
}

function requiredCalculation(
  state: ReturnType<typeof currentState>,
  calculationId: string,
): RfCalculationRecord {
  const calculation = state.rfCalculations.find(({ id }) => id === calculationId);
  if (!calculation)
    throw new McpServiceError("not_found", `RF calculation '${calculationId}' was not found`);
  return calculation;
}

function agentReferences(
  references: readonly RfDataReferenceInput[],
  actorId: string,
  occurredAt: string,
): RfDataReference[] {
  return references.map((reference) => ({
    id: reference.id,
    kind: reference.kind,
    source: reference.source,
    ...(reference.sourceRevision === undefined ? {} : { sourceRevision: reference.sourceRevision }),
    ...(reference.retrievedAt === undefined ? {} : { retrievedAt: reference.retrievedAt }),
    ...(reference.checksum === undefined ? {} : { checksum: reference.checksum }),
    ...(reference.uri === undefined ? {} : { uri: reference.uri }),
    ...(reference.coverage === undefined ? {} : { coverage: reference.coverage }),
    provenance: {
      method: reference.provenance.method,
      actorId,
      recordedAt: occurredAt,
      ...(reference.provenance.source === undefined ? {} : { source: reference.provenance.source }),
      ...(reference.provenance.sourceRevision === undefined
        ? {}
        : { sourceRevision: reference.provenance.sourceRevision }),
      ...(reference.provenance.confidence === undefined
        ? {}
        : { confidence: reference.provenance.confidence }),
      ...(reference.provenance.notes === undefined ? {} : { notes: reference.provenance.notes }),
    },
  }));
}

function warningMessages(
  warnings: readonly { code: string; message: string; field?: string | undefined }[],
): string[] {
  return warnings.map(
    ({ code, message, field }) => `${code}${field === undefined ? "" : ` (${field})`}: ${message}`,
  );
}

function snakeCaseValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeCaseValue);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`),
      snakeCaseValue(item),
    ]),
  );
}

interface RfCoreCalculationResult {
  value: unknown;
  calculation: { id: string; version: string };
  warnings: readonly { code: string; message: string; field?: string | undefined }[];
}

type RfCoreEvaluation =
  | { status: "calculated"; result: RfCoreCalculationResult }
  | {
      status: "missing-input" | "unsupported";
      reasonCode: string;
      message: string;
      missingInputs: readonly string[];
      warnings: readonly { code: string; message: string; field?: string | undefined }[];
    };

function modelIdentity(result: RfCoreCalculationResult): RfModelIdentity {
  return {
    id: result.calculation.id,
    version: result.calculation.version,
    implementation: RF_CORE_IMPLEMENTATION,
  };
}

function evaluationOutcome(
  evaluation: RfCoreEvaluation,
  fallbackModel: RfModelIdentity,
): { model: RfModelIdentity; attempt: RfModelAttempt } {
  if (evaluation.status === "calculated") {
    return {
      model: modelIdentity(evaluation.result),
      attempt: {
        status: "complete",
        outputs: cloneJson(evaluation.result.value) as Record<string, JsonValue>,
        warnings: warningMessages(evaluation.result.warnings),
      },
    };
  }
  const missingInputs =
    evaluation.missingInputs.length > 0
      ? evaluation.missingInputs.map((path) => ({
          path: `inputs.${path}`,
          reason: evaluation.message,
          requiredBy: [fallbackModel.id],
        }))
      : [
          {
            path: "inputs.applicability",
            reason: evaluation.message,
            requiredBy: [fallbackModel.id],
          },
        ];
  return {
    model: fallbackModel,
    attempt: {
      status: "blocked",
      missingInputs,
      warnings: [
        `${evaluation.reasonCode}: ${evaluation.message}`,
        ...warningMessages(evaluation.warnings),
      ],
    },
  };
}

function calculationFailure(error: unknown): NonNullable<RfCalculationRecord["failure"]> {
  if (error instanceof RfValidationError) {
    return {
      code: "RF_INPUT_VALIDATION_FAILED",
      message: error.message,
      details: { issues: error.issues as unknown as JsonValue },
    };
  }
  return {
    code: "RF_MODEL_INVOCATION_FAILED",
    message: error instanceof Error ? error.message : "Unknown RF model failure",
  };
}

export class RfService {
  /** Content-addressed terrain packages this connection has already uploaded (see #271). */
  readonly #terrainPackages = new TerrainPackageHandleStore();

  constructor(private readonly context: ServiceContext) {}

  /**
   * Resolves a terrain tool's package from either inline `content` bytes or a `package_ref` handle
   * returned by an earlier call in this session. Exactly one must be present. Inline bytes are
   * verified and cached under their payload digest; a handle is looked up in that cache and a miss
   * returns a typed error instructing the agent to re-send the bytes once. A handle never performs
   * a fetch: it references package bytes supplied by the agent, including bytes returned by an
   * earlier acquire_terrain_profile call.
   */
  #resolveTerrainPackage(input: {
    content?: string | undefined;
    package_ref?: string | undefined;
  }): {
    package: TerrainProfilePackage;
    handle: string;
  } {
    const hasContent = input.content !== undefined;
    const hasRef = input.package_ref !== undefined;
    if (hasContent === hasRef)
      throw new McpServiceError(
        "validation_failed",
        "Provide exactly one of 'content' (the terrain package bytes) or 'package_ref' (the package_handle returned by an earlier call this session)",
      );
    if (input.content !== undefined) {
      const verified = parseTerrainProfilePackage(input.content);
      const handle = verified.integrity.payloadSha256;
      this.#terrainPackages.put(handle, verified, Buffer.byteLength(input.content, "utf8"));
      return { package: verified, handle };
    }
    const handle = input.package_ref as string;
    const cached = this.#terrainPackages.get(handle);
    if (cached === undefined)
      throw new McpServiceError(
        "not_found",
        `No terrain package with handle '${handle}' is held in this session; send the bytes once in 'content', then reuse the returned package_handle as 'package_ref'`,
      );
    return { package: cached, handle };
  }

  private async persistModelCalculation(
    tool: MutatingToolName,
    input: WriteEnvelope & { calculation_id: string; design_id: string },
    semanticInput: Record<string, unknown>,
    inputs: Record<string, JsonValue>,
    fallbackModel: RfModelIdentity,
    invoke: (
      design: RfDesignRecord,
      state: ReturnType<typeof currentState>,
      occurredAt: string,
    ) => { model: RfModelIdentity; attempt: RfModelAttempt; references?: RfDataReference[] },
  ): Promise<RfCalculationWriteResult> {
    const result = await this.context.write(
      "rf",
      tool,
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const design = requiredDesign(state, input.design_id);
        scopedScenario(this.context.scope, design.scenarioId);
        assertScenarioWritable(state, design.scenarioId);
        const liveFingerprint = rfDependencyFingerprint(state, design.rfLinkId);
        let outcome: {
          model: RfModelIdentity;
          attempt: RfModelAttempt;
          references?: RfDataReference[];
        };
        if (liveFingerprint === undefined || liveFingerprint !== design.dependencyFingerprint) {
          outcome = {
            model: fallbackModel,
            attempt: {
              status: "blocked",
              missingInputs: [
                {
                  path: "design.dependencyFingerprint",
                  reason:
                    "The durable design no longer matches the live RF link engineering inputs or endpoint coordinates.",
                  requiredBy: [fallbackModel.id],
                },
              ],
              warnings: ["No model invocation occurred because the durable design is stale."],
            },
          };
        } else {
          try {
            outcome = invoke(design, state, occurredAt);
          } catch (error) {
            outcome = {
              model: fallbackModel,
              attempt: {
                status: "failed",
                failure: calculationFailure(error),
                warnings: ["The model invocation failed; no usable output was persisted."],
              },
            };
          }
        }
        return recordRfModelCalculation(
          ledger,
          {
            calculationId: input.calculation_id,
            designId: design.id,
            model: outcome.model,
            inputs,
            attempt: outcome.attempt,
            ...(outcome.references === undefined ? {} : { references: outcome.references }),
          },
          {
            transactionId: this.context.transactionId(ledger, input, tool, semanticInput),
            expectedRevision: input.expected_revision,
            occurredAt,
            reason: input.reason,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            provenanceSource: this.context.provenanceSource,
          },
        ).ledger;
      },
    );
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const calculation = effectiveCalculation(
      state,
      requiredCalculation(state, input.calculation_id),
    );
    scopedScenario(this.context.scope, calculation.scenarioId);
    return { ...result, calculation };
  }

  async listRfDesigns(input: {
    scenario_ref?: string | undefined;
    rf_link_id?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const state = currentState(ledger);
    if (input.rf_link_id !== undefined) {
      const link = requiredRfLink(state, input.rf_link_id);
      scopedScenario(this.context.scope, link.scenarioId);
      if (scenarioRef !== undefined && link.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `RF link '${link.id}' is outside scenario '${scenarioRef}'`,
        );
    }
    const designs = state.rfDesigns.filter(
      (design) =>
        (scenarioRef === undefined || design.scenarioId === scenarioRef) &&
        (input.rf_link_id === undefined || design.rfLinkId === input.rf_link_id),
    );
    return { designs, count: designs.length, revision: currentSnapshot(ledger).revision };
  }

  async getRfDesign(input: { design_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const design = requiredDesign(currentState(ledger), input.design_id);
    scopedScenario(this.context.scope, design.scenarioId);
    return { design, revision: currentSnapshot(ledger).revision };
  }

  async createRfDesign(
    input: WriteEnvelope & { design: RfDesignCreateInput },
  ): Promise<WriteResult> {
    const semanticInput = { design: input.design };
    return this.context.write(
      "rf",
      "create_rf_design",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const link = requiredRfLink(state, input.design.rfLinkId);
        scopedScenario(this.context.scope, input.design.scenarioId);
        assertScenarioWritable(state, input.design.scenarioId);
        if (link.scenarioId !== input.design.scenarioId)
          throw new McpServiceError(
            "dependency_conflict",
            `RF link '${link.id}' belongs to another scenario`,
          );
        return createRfDesignRecord(
          ledger,
          {
            id: input.design.id,
            scenarioId: input.design.scenarioId,
            rfLinkId: input.design.rfLinkId,
            name: input.design.name,
            status: input.design.status,
            endpointA: cloneJson(input.design.endpointA) as RfDesignRecord["endpointA"],
            endpointB: cloneJson(input.design.endpointB) as RfDesignRecord["endpointB"],
            path: cloneJson(input.design.path) as RfDesignRecord["path"],
            requestedModels: input.design.requestedModels,
            missingInputs: input.design.missingInputs,
            references: agentReferences(
              input.design.references,
              this.context.scope.actorId,
              occurredAt,
            ),
            ...(input.design.notes === undefined ? {} : { notes: input.design.notes }),
          },
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "create_rf_design",
              semanticInput,
            ),
            expectedRevision: input.expected_revision,
            occurredAt,
            reason: input.reason,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            provenanceSource: this.context.provenanceSource,
          },
        ).ledger;
      },
    );
  }

  async updateRfDesign(
    input: WriteEnvelope & { design_id: string; patch: RfDesignPatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { design_id: input.design_id, patch: input.patch };
    return this.context.write(
      "rf",
      "update_rf_design",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredDesign(state, input.design_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        const patch: RfDesignPatchValue = {
          ...(input.patch.name === undefined ? {} : { name: input.patch.name }),
          ...(input.patch.status === undefined ? {} : { status: input.patch.status }),
          ...(input.patch.endpointA === undefined
            ? {}
            : {
                endpointA: cloneJson(input.patch.endpointA) as RfDesignRecord["endpointA"],
              }),
          ...(input.patch.endpointB === undefined
            ? {}
            : {
                endpointB: cloneJson(input.patch.endpointB) as RfDesignRecord["endpointB"],
              }),
          ...(input.patch.path === undefined
            ? {}
            : { path: cloneJson(input.patch.path) as RfDesignRecord["path"] }),
          ...(input.patch.requestedModels === undefined
            ? {}
            : { requestedModels: input.patch.requestedModels }),
          ...(input.patch.missingInputs === undefined
            ? {}
            : { missingInputs: input.patch.missingInputs }),
          ...(input.patch.supersededByDesignId === undefined
            ? {}
            : { supersededByDesignId: input.patch.supersededByDesignId }),
          ...(input.patch.notes === undefined ? {} : { notes: input.patch.notes }),
          ...(input.patch.references === undefined
            ? {}
            : {
                references: agentReferences(
                  input.patch.references,
                  this.context.scope.actorId,
                  occurredAt,
                ),
              }),
        };
        return updateRfDesignRecord(ledger, before.id, patch, {
          transactionId: this.context.transactionId(
            ledger,
            input,
            "update_rf_design",
            semanticInput,
          ),
          expectedRevision: input.expected_revision,
          occurredAt,
          reason: input.reason,
          actorId: this.context.scope.actorId,
          actorType: this.context.actorType,
          provenanceSource: this.context.provenanceSource,
        }).ledger;
      },
    );
  }

  async listRfCalculations(input: {
    scenario_ref?: string | undefined;
    rf_link_id?: string | undefined;
    design_id?: string | undefined;
    status?: RfCalculationRecord["status"] | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const state = currentState(ledger);
    if (input.rf_link_id !== undefined) {
      const link = requiredRfLink(state, input.rf_link_id);
      scopedScenario(this.context.scope, link.scenarioId);
      if (scenarioRef !== undefined && link.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `RF link '${link.id}' is outside scenario '${scenarioRef}'`,
        );
    }
    if (input.design_id !== undefined) {
      const design = requiredDesign(state, input.design_id);
      scopedScenario(this.context.scope, design.scenarioId);
      if (scenarioRef !== undefined && design.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `RF design '${design.id}' is outside scenario '${scenarioRef}'`,
        );
      if (input.rf_link_id !== undefined && design.rfLinkId !== input.rf_link_id)
        throw new McpServiceError(
          "dependency_conflict",
          `RF design '${design.id}' does not belong to RF link '${input.rf_link_id}'`,
        );
    }
    const calculations = state.rfCalculations
      .map((calculation) => effectiveCalculation(state, calculation))
      .filter(
        (calculation) =>
          (scenarioRef === undefined || calculation.scenarioId === scenarioRef) &&
          (input.rf_link_id === undefined || calculation.rfLinkId === input.rf_link_id) &&
          (input.design_id === undefined || calculation.designId === input.design_id) &&
          (input.status === undefined || calculation.status === input.status),
      );
    return {
      calculations,
      count: calculations.length,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async getRfCalculation(input: { calculation_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const calculation = effectiveCalculation(
      state,
      requiredCalculation(state, input.calculation_id),
    );
    scopedScenario(this.context.scope, calculation.scenarioId);
    return { calculation, revision: currentSnapshot(ledger).revision };
  }

  async calculateAndPersistScalarLinkBudget(
    input: PersistScalarLinkBudgetInput,
  ): Promise<RfCalculationWriteResult> {
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
      transmit_power_dbm: input.transmit_power_dbm,
      transmitter_cable_loss_db: input.transmitter_cable_loss_db,
      transmitter_miscellaneous_loss_db: input.transmitter_miscellaneous_loss_db,
      transmitter_antenna_gain_dbi: input.transmitter_antenna_gain_dbi,
      path_loss_db: input.path_loss_db,
      receiver_antenna_gain_dbi: input.receiver_antenna_gain_dbi,
      receiver_cable_loss_db: input.receiver_cable_loss_db,
      receiver_miscellaneous_loss_db: input.receiver_miscellaneous_loss_db,
      receiver_sensitivity_dbm: input.receiver_sensitivity_dbm,
      input_provenance: input.input_provenance,
    };
    const provenance =
      input.input_provenance === undefined
        ? undefined
        : calculationProvenance(input.input_provenance);
    const inputs: Record<string, JsonValue> = {
      ...(input.transmit_power_dbm === undefined
        ? {}
        : { transmitPowerDbm: input.transmit_power_dbm }),
      ...(input.transmitter_cable_loss_db === undefined
        ? {}
        : { transmitterCableLossDb: input.transmitter_cable_loss_db }),
      ...(input.transmitter_miscellaneous_loss_db === undefined
        ? {}
        : { transmitterMiscellaneousLossDb: input.transmitter_miscellaneous_loss_db }),
      ...(input.transmitter_antenna_gain_dbi === undefined
        ? {}
        : { transmitterAntennaGainDbi: input.transmitter_antenna_gain_dbi }),
      ...(input.path_loss_db === undefined ? {} : { pathLossDb: input.path_loss_db }),
      ...(input.receiver_antenna_gain_dbi === undefined
        ? {}
        : { receiverAntennaGainDbi: input.receiver_antenna_gain_dbi }),
      ...(input.receiver_cable_loss_db === undefined
        ? {}
        : { receiverCableLossDb: input.receiver_cable_loss_db }),
      ...(input.receiver_miscellaneous_loss_db === undefined
        ? {}
        : { receiverMiscellaneousLossDb: input.receiver_miscellaneous_loss_db }),
      ...(input.receiver_sensitivity_dbm === undefined
        ? {}
        : { receiverSensitivityDbm: input.receiver_sensitivity_dbm }),
      ...(provenance === undefined
        ? {}
        : { provenance: cloneJson(provenance) as unknown as JsonValue }),
    };
    const required: Array<[keyof PersistScalarLinkBudgetInput, string]> = [
      ["transmit_power_dbm", "inputs.transmitPowerDbm"],
      ["transmitter_cable_loss_db", "inputs.transmitterCableLossDb"],
      ["transmitter_miscellaneous_loss_db", "inputs.transmitterMiscellaneousLossDb"],
      ["transmitter_antenna_gain_dbi", "inputs.transmitterAntennaGainDbi"],
      ["path_loss_db", "inputs.pathLossDb"],
      ["receiver_antenna_gain_dbi", "inputs.receiverAntennaGainDbi"],
      ["receiver_cable_loss_db", "inputs.receiverCableLossDb"],
      ["receiver_miscellaneous_loss_db", "inputs.receiverMiscellaneousLossDb"],
    ];
    return this.persistModelCalculation(
      "calculate_and_persist_scalar_link_budget",
      input,
      semanticInput,
      inputs,
      SCALAR_LINK_BUDGET_MODEL,
      () => {
        const missingInputs: RfMissingInput[] = required
          .filter(([key]) => input[key] === undefined)
          .map(([, path]) => ({
            path,
            reason: "The caller did not supply this scalar link-budget input.",
            requiredBy: [SCALAR_LINK_BUDGET_MODEL.id],
          }));
        if (missingInputs.length > 0) {
          return {
            model: SCALAR_LINK_BUDGET_MODEL,
            attempt: {
              status: "blocked",
              missingInputs,
              warnings: [
                "No model invocation occurred because required explicit inputs were absent.",
              ],
            },
          };
        }
        const modelResult = calculateLinkBudget({
          transmitPowerDbm: input.transmit_power_dbm as number,
          transmitterCableLossDb: input.transmitter_cable_loss_db as number,
          transmitterMiscellaneousLossDb: input.transmitter_miscellaneous_loss_db as number,
          transmitterAntennaGainDbi: input.transmitter_antenna_gain_dbi as number,
          pathLossDb: input.path_loss_db as number,
          receiverAntennaGainDbi: input.receiver_antenna_gain_dbi as number,
          receiverCableLossDb: input.receiver_cable_loss_db as number,
          receiverMiscellaneousLossDb: input.receiver_miscellaneous_loss_db as number,
          ...(input.receiver_sensitivity_dbm === undefined
            ? {}
            : { receiverSensitivityDbm: input.receiver_sensitivity_dbm }),
          ...(provenance === undefined ? {} : { provenance }),
        });
        const sensitivityMissing: RfMissingInput[] =
          input.receiver_sensitivity_dbm === undefined
            ? [
                {
                  path: "inputs.receiverSensitivityDbm",
                  reason:
                    "Received power was calculated, but no receiver sensitivity was supplied for fade margin or pass/fail.",
                  requiredBy: [`${SCALAR_LINK_BUDGET_MODEL.id}:fade-margin`],
                },
              ]
            : [];
        return {
          model: modelIdentity(modelResult),
          attempt: {
            status: sensitivityMissing.length === 0 ? "complete" : "partial",
            outputs: cloneJson(modelResult.value) as unknown as Record<string, JsonValue>,
            ...(sensitivityMissing.length === 0 ? {} : { missingInputs: sensitivityMissing }),
            warnings: warningMessages(modelResult.warnings),
          } as RfModelAttempt,
        };
      },
    );
  }

  async calculateAndPersistStoredLinkFspl(
    input: PersistStoredLinkFsplInput,
  ): Promise<RfCalculationWriteResult> {
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
    };
    const result = await this.context.write(
      "rf",
      "calculate_and_persist_stored_link_fspl",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const design = requiredDesign(state, input.design_id);
        scopedScenario(this.context.scope, design.scenarioId);
        assertScenarioWritable(state, design.scenarioId);
        const result = calculateStoredLinkFspl(
          ledger,
          {
            rfLinkId: design.rfLinkId,
            designId: design.id,
            calculationId: input.calculation_id,
          },
          {
            transactionId: this.context.transactionId(
              ledger,
              input,
              "calculate_and_persist_stored_link_fspl",
              semanticInput,
            ),
            expectedRevision: input.expected_revision,
            occurredAt,
            reason: input.reason,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            provenanceSource: this.context.provenanceSource,
          },
        );
        return result.ledger;
      },
    );
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const calculation = effectiveCalculation(
      state,
      requiredCalculation(state, input.calculation_id),
    );
    scopedScenario(this.context.scope, calculation.scenarioId);
    return { ...result, calculation };
  }

  async analyzeTerrainPackage(input: AnalyzeTerrainPackageInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const { package: terrainPackage, handle } = this.#resolveTerrainPackage(input);
    const elevations = requireCompleteTerrainProfile(terrainPackage.profile);
    const source = terrainPackage.profile.samples[0]?.source;
    const analysis = analyzeTerrainProfile({
      frequencyHz: input.frequency_ghz * 1_000_000_000,
      transmitterAntennaHeightMetersAgl: input.transmitter_antenna_height_m_agl,
      receiverAntennaHeightMetersAgl: input.receiver_antenna_height_m_agl,
      maximumRecommendedSampleSpacingMeters: input.maximum_recommended_sample_spacing_m,
      profile: terrainPackage.profile.samples.map((sample, index) => ({
        distanceFromTransmitterMeters: sample.distanceMeters,
        groundElevationMetersAmsl: elevations[index] as number,
      })),
      provenance: [
        {
          sourceId: `terrain-package:${terrainPackage.profile.id}`,
          sourceType: "import",
          name: source?.datasetName ?? "Verified terrain profile package",
          ...(source?.serviceVersion === undefined ? {} : { version: source.serviceVersion }),
          ...(source?.endpoint === undefined ? {} : { uri: source.endpoint }),
          ...(source?.retrievedAt === undefined ? {} : { retrievedAt: source.retrievedAt }),
          checksum: terrainPackage.integrity.payloadSha256,
          ...(source?.resolutionMeters === null || source?.resolutionMeters === undefined
            ? {}
            : { resolutionMeters: source.resolutionMeters }),
          notes:
            "The package checksum covers every sample; exact per-response checksums and raster metadata remain in the returned terrain package metadata.",
        },
      ],
    });
    return {
      profile: {
        id: terrainPackage.profile.id,
        link_id: terrainPackage.profile.linkId,
        generated_at: terrainPackage.profile.generatedAt,
        sample_count: terrainPackage.profile.samples.length,
        spacing_m: terrainPackage.profile.spacingMeters,
        diagnostics: terrainPackage.profile.diagnostics,
        payload_sha256: terrainPackage.integrity.payloadSha256,
      },
      package_handle: handle,
      analysis,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async sweepTerrainHeights(input: SweepTerrainHeightsInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const { package: terrainPackage, handle } = this.#resolveTerrainPackage(input);
    const elevations = requireCompleteTerrainProfile(terrainPackage.profile);
    const source = terrainPackage.profile.samples[0]?.source;
    const provenance: DataProvenance[] = [
      {
        sourceId: `terrain-package:${terrainPackage.profile.id}`,
        sourceType: "import",
        name: source?.datasetName ?? "Verified terrain profile package",
        checksum: terrainPackage.integrity.payloadSha256,
      },
    ];
    const result = sweepTerrainProfileHeights({
      frequencyHz: input.frequency_ghz * 1e9,
      transmitterHeightOptionsMetersAgl: input.transmitter_height_options_m_agl,
      receiverHeightOptionsMetersAgl: input.receiver_height_options_m_agl,
      maximumRecommendedSampleSpacingMeters: input.maximum_recommended_sample_spacing_m,
      ...(input.required_fresnel_clearance_ratio === undefined
        ? {}
        : { requiredFresnelClearanceRatio: input.required_fresnel_clearance_ratio }),
      profile: terrainPackage.profile.samples.map((sample, index) => ({
        distanceFromTransmitterMeters: sample.distanceMeters,
        groundElevationMetersAmsl: elevations[index] as number,
      })),
      ...(input.budget === undefined
        ? {}
        : {
            budget: {
              transmitPowerDbm: input.budget.transmit_power_dbm,
              transmitterAntennaGainDbi: input.budget.transmitter_antenna_gain_dbi,
              receiverAntennaGainDbi: input.budget.receiver_antenna_gain_dbi,
              ...(input.budget.transmitter_cable_loss_db === undefined
                ? {}
                : { transmitterCableLossDb: input.budget.transmitter_cable_loss_db }),
              ...(input.budget.receiver_cable_loss_db === undefined
                ? {}
                : { receiverCableLossDb: input.budget.receiver_cable_loss_db }),
              ...(input.budget.receiver_sensitivity_dbm === undefined
                ? {}
                : { receiverSensitivityDbm: input.budget.receiver_sensitivity_dbm }),
            },
          }),
      provenance,
    });
    return {
      profile: {
        id: terrainPackage.profile.id,
        link_id: terrainPackage.profile.linkId,
        sample_count: terrainPackage.profile.samples.length,
        spacing_m: terrainPackage.profile.spacingMeters,
        payload_sha256: terrainPackage.integrity.payloadSha256,
      },
      package_handle: handle,
      sweep: snakeCaseValue(result),
      limitation:
        "Terrain LOS/Fresnel screening; diffraction remains ModelNotCalculated unless its applicability is established, and final designs require LINKPlanner validation.",
      missing_inputs: input.budget === undefined ? ["budget"] : [],
      revision: currentSnapshot(ledger).revision,
    };
  }

  async evaluateCoverage(input: EvaluateCoverageInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const endpoints = (values: EvaluateCoverageInput["candidates"]) =>
      values.map((value) => ({
        ref: value.ref,
        latitude: value.latitude,
        longitude: value.longitude,
        ...(value.antenna_height_m_agl === undefined
          ? {}
          : { antennaHeightMetersAgl: value.antenna_height_m_agl }),
      }));
    const coverage = evaluateCoverage({
      frequencyHz: input.frequency_mhz * 1e6,
      thresholdDbm: input.threshold_dbm,
      candidates: endpoints(input.candidates),
      subscribers: endpoints(input.subscribers),
      budget: {
        transmitPowerDbm: input.transmit_power_dbm,
        transmitterAntennaGainDbi: input.transmitter_antenna_gain_dbi,
        receiverAntennaGainDbi: input.receiver_antenna_gain_dbi,
        ...(input.transmitter_cable_loss_db === undefined
          ? {}
          : { transmitterCableLossDb: input.transmitter_cable_loss_db }),
        ...(input.receiver_cable_loss_db === undefined
          ? {}
          : { receiverCableLossDb: input.receiver_cable_loss_db }),
      },
      ...(input.max_selected_candidates === undefined
        ? {}
        : { maxSelectedCandidates: input.max_selected_candidates }),
      ...(input.include_pairs === undefined ? {} : { includePairs: input.include_pairs }),
    });
    return {
      coverage: snakeCaseValue(coverage),
      limitation:
        "Free-space screening only: terrain, clutter, interference, availability, and vendor performance are not evaluated; antenna heights are declared but not modeled.",
      missing_inputs: [],
      revision: currentSnapshot(ledger).revision,
    };
  }

  async getItmEngineCapability(): Promise<Record<string, unknown>> {
    await this.context.load("rf");
    return getItmEngineCapability();
  }

  async calculateItmPointToPoint(input: CalculateItmInput): Promise<RfCalculationWriteResult> {
    const prepared = prepareItmCalculation(input);
    return this.persistModelCalculation(
      "calculate_itm_point_to_point",
      input,
      { calculation_id: input.calculation_id, design_id: input.design_id, ...prepared.inputs },
      prepared.inputs,
      ITM_MODEL,
      (design, state, occurredAt) =>
        runItmAttempt(
          input,
          prepared.terrain,
          design,
          state,
          this.context.scope.actorId,
          occurredAt,
        ),
    );
  }

  async calculateGaseousAttenuation(
    input: CalculateGaseousAttenuationInput,
  ): Promise<RfCalculationWriteResult> {
    const atmosphericState = {
      frequencyGigahertz: input.frequency_ghz,
      temperatureKelvin: input.temperature_k,
      dryAirPressureHectopascals: input.dry_air_pressure_hpa,
      ...(input.water_vapour_partial_pressure_hpa === undefined
        ? {}
        : { waterVapourPartialPressureHectopascals: input.water_vapour_partial_pressure_hpa }),
      ...(input.water_vapour_density_g_m3 === undefined
        ? {}
        : { waterVapourDensityGramsPerCubicMeter: input.water_vapour_density_g_m3 }),
    };
    const inputs = {
      ...atmosphericState,
      ...(input.path_length_km === undefined ? {} : { pathLengthKilometers: input.path_length_km }),
    } as Record<string, JsonValue>;
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
      ...inputs,
    };
    const fallbackModel =
      input.path_length_km === undefined ? GASEOUS_SPECIFIC_MODEL : GASEOUS_PATH_MODEL;
    return this.persistModelCalculation(
      "calculate_gaseous_attenuation",
      input,
      semanticInput,
      inputs,
      fallbackModel,
      () => {
        const modelResult =
          input.path_length_km === undefined
            ? calculateGaseousSpecificAttenuation(atmosphericState)
            : calculateTerrestrialGaseousAttenuation({
                ...atmosphericState,
                pathLengthKilometers: input.path_length_km,
              });
        return {
          model: modelIdentity(modelResult),
          attempt: {
            status: "complete",
            outputs: cloneJson(modelResult.value) as unknown as Record<string, JsonValue>,
            warnings: warningMessages(modelResult.warnings),
          },
        };
      },
    );
  }

  async calculateRainAttenuation(
    input: CalculateRainAttenuationInput,
  ): Promise<RfCalculationWriteResult> {
    const provenance =
      input.input_provenance === undefined
        ? undefined
        : calculationProvenance(input.input_provenance);
    const inputs: Record<string, JsonValue> = {
      ...(provenance === undefined
        ? {}
        : { provenance: cloneJson(provenance) as unknown as JsonValue }),
      frequencyGigahertz: input.frequency_ghz,
      pathLengthKilometers: input.path_length_km,
      pathElevationAngleDegrees: input.path_elevation_angle_deg,
      polarizationTiltAngleDegrees: input.polarization_tilt_angle_deg,
      ...(input.rain_rate_exceeded_001_mm_h === undefined
        ? {}
        : { rainRateExceeded001MillimetersPerHour: input.rain_rate_exceeded_001_mm_h }),
      ...(input.exceedance_percentage === undefined
        ? {}
        : { exceedancePercentage: input.exceedance_percentage }),
      ...(input.precipitation_phase === undefined
        ? {}
        : { precipitationPhase: input.precipitation_phase }),
    };
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
      ...inputs,
    };
    return this.persistModelCalculation(
      "calculate_rain_attenuation",
      input,
      semanticInput,
      inputs,
      RAIN_MODEL,
      () =>
        evaluationOutcome(
          evaluateRainPathAttenuation({
            ...(provenance === undefined ? {} : { provenance }),
            frequencyGigahertz: input.frequency_ghz,
            pathLengthKilometers: input.path_length_km,
            pathElevationAngleDegrees: input.path_elevation_angle_deg,
            polarizationTiltAngleDegrees: input.polarization_tilt_angle_deg,
            ...(input.rain_rate_exceeded_001_mm_h === undefined
              ? {}
              : {
                  rainRateExceeded001MillimetersPerHour: input.rain_rate_exceeded_001_mm_h,
                }),
            ...(input.exceedance_percentage === undefined
              ? {}
              : { exceedancePercentage: input.exceedance_percentage }),
            ...(input.precipitation_phase === undefined
              ? {}
              : { precipitationPhase: input.precipitation_phase }),
          }),
          RAIN_MODEL,
        ),
    );
  }

  async calculatePropagationOutage(
    input: CalculatePropagationOutageInput,
  ): Promise<RfCalculationWriteResult> {
    const parameters = {
      ...(cloneJson(
        input.parameters,
      ) as unknown as import("@ayrical-rf/rf-core").PropagationOutageInput),
      ...(input.input_provenance === undefined
        ? {}
        : { provenance: calculationProvenance(input.input_provenance) }),
    };
    const inputs = cloneJson(parameters) as unknown as Record<string, JsonValue>;
    const model = {
      id: PROPAGATION_OUTAGE_MODEL.id,
      version: PROPAGATION_OUTAGE_MODEL.version,
      implementation: RF_CORE_IMPLEMENTATION,
    };
    return this.persistModelCalculation(
      "calculate_propagation_outage",
      input,
      { calculation_id: input.calculation_id, design_id: input.design_id, ...inputs },
      inputs,
      model,
      (design, state) => {
        const missingInputs = propagationDesignConflicts(
          parameters,
          design,
          requiredRfLink(state, design.rfLinkId),
        );
        if (missingInputs.length)
          return {
            model,
            attempt: {
              status: "blocked",
              missingInputs,
              warnings: [
                "No propagation model invocation occurred because supplied inputs contradict the durable design or live RF link.",
              ],
            },
          };
        return evaluationOutcome(evaluatePropagationOutage(parameters), model);
      },
    );
  }

  async calculateMultipathOutage(
    input: CalculateMultipathOutageInput,
  ): Promise<RfCalculationWriteResult> {
    const provenance =
      input.input_provenance === undefined
        ? undefined
        : calculationProvenance(input.input_provenance);
    const inputs: Record<string, JsonValue> = {
      frequencyGigahertz: input.frequency_ghz,
      pathLengthKilometers: input.path_length_km,
      fadeDepthDb: input.fade_depth_db,
      transmitterAntennaAltitudeMetersAmsl: input.transmitter_antenna_altitude_m_amsl,
      receiverAntennaAltitudeMetersAmsl: input.receiver_antenna_altitude_m_amsl,
      meanTerrainElevationMetersAmsl: input.mean_terrain_elevation_m_amsl,
      ...(input.mean_terrain_excludes_trees === undefined
        ? {}
        : { meanTerrainExcludesTrees: input.mean_terrain_excludes_trees }),
      ...(input.geoclimatic_factor_worst_month_percent === undefined
        ? {}
        : {
            geoclimaticFactorWorstMonthPercent: input.geoclimatic_factor_worst_month_percent,
          }),
      ...(input.refractivity_increase_dnd75_n_units === undefined
        ? {}
        : { refractivityIncreaseDnd75NUnits: input.refractivity_increase_dnd75_n_units }),
      ...(input.path_clearance_condition === undefined
        ? {}
        : { pathClearanceCondition: input.path_clearance_condition }),
      ...(provenance === undefined
        ? {}
        : { provenance: cloneJson(provenance) as unknown as JsonValue }),
    };
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
      ...inputs,
    };
    return this.persistModelCalculation(
      "calculate_multipath_outage",
      input,
      semanticInput,
      inputs,
      MULTIPATH_MODEL,
      () =>
        evaluationOutcome(
          evaluateMultipathNonSelectiveOutage({
            frequencyGigahertz: input.frequency_ghz,
            pathLengthKilometers: input.path_length_km,
            fadeDepthDb: input.fade_depth_db,
            transmitterAntennaAltitudeMetersAmsl: input.transmitter_antenna_altitude_m_amsl,
            receiverAntennaAltitudeMetersAmsl: input.receiver_antenna_altitude_m_amsl,
            meanTerrainElevationMetersAmsl: input.mean_terrain_elevation_m_amsl,
            ...(input.mean_terrain_excludes_trees === undefined
              ? {}
              : { meanTerrainExcludesTrees: input.mean_terrain_excludes_trees }),
            ...(input.geoclimatic_factor_worst_month_percent === undefined
              ? {}
              : {
                  geoclimaticFactorWorstMonthPercent: input.geoclimatic_factor_worst_month_percent,
                }),
            ...(input.refractivity_increase_dnd75_n_units === undefined
              ? {}
              : {
                  refractivityIncreaseDnd75NUnits: input.refractivity_increase_dnd75_n_units,
                }),
            ...(input.path_clearance_condition === undefined
              ? {}
              : { pathClearanceCondition: input.path_clearance_condition }),
            ...(provenance === undefined ? {} : { provenance }),
          }),
          MULTIPATH_MODEL,
        ),
    );
  }

  async calculateAverageTerrainDiffraction(
    input: CalculateAverageTerrainDiffractionInput,
  ): Promise<RfCalculationWriteResult> {
    const provenance =
      input.input_provenance === undefined
        ? undefined
        : calculationProvenance(input.input_provenance);
    const inputs: Record<string, JsonValue> = {
      frequencyGigahertz: input.frequency_ghz,
      distanceFromTransmitterKilometers: input.distance_from_transmitter_km,
      distanceToReceiverKilometers: input.distance_to_receiver_km,
      pathClearanceAboveObstructionMeters: input.path_clearance_above_obstruction_m,
      ...(input.terrain_model === undefined ? {} : { terrainModel: input.terrain_model }),
      ...(input.clutter_treatment === undefined
        ? {}
        : { clutterTreatment: input.clutter_treatment }),
      ...(provenance === undefined
        ? {}
        : { provenance: cloneJson(provenance) as unknown as JsonValue }),
    };
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
      ...inputs,
    };
    return this.persistModelCalculation(
      "calculate_average_terrain_diffraction",
      input,
      semanticInput,
      inputs,
      DIFFRACTION_MODEL,
      () =>
        evaluationOutcome(
          evaluateAverageTerrainDiffractionLoss({
            frequencyGigahertz: input.frequency_ghz,
            distanceFromTransmitterKilometers: input.distance_from_transmitter_km,
            distanceToReceiverKilometers: input.distance_to_receiver_km,
            pathClearanceAboveObstructionMeters: input.path_clearance_above_obstruction_m,
            ...(input.terrain_model === undefined ? {} : { terrainModel: input.terrain_model }),
            ...(input.clutter_treatment === undefined
              ? {}
              : { clutterTreatment: input.clutter_treatment }),
            ...(provenance === undefined ? {} : { provenance }),
          }),
          DIFFRACTION_MODEL,
        ),
    );
  }

  async calculateTerrestrialClutter(
    input: CalculateTerrestrialClutterInput,
  ): Promise<RfCalculationWriteResult> {
    const provenance =
      input.input_provenance === undefined
        ? undefined
        : calculationProvenance(input.input_provenance);
    const inputs: Record<string, JsonValue> = {
      frequencyGigahertz: input.frequency_ghz,
      pathLengthKilometers: input.path_length_km,
      percentageLocations: input.percentage_locations,
      clutteredTerminalCount: input.cluttered_terminal_count,
      ...(input.environment === undefined ? {} : { environment: input.environment }),
      ...(input.terminal_height_condition === undefined
        ? {}
        : { terminalHeightCondition: input.terminal_height_condition }),
      ...(input.underlying_model_clutter_accounting === undefined
        ? {}
        : {
            underlyingModelClutterAccounting: input.underlying_model_clutter_accounting,
          }),
      ...(provenance === undefined
        ? {}
        : { provenance: cloneJson(provenance) as unknown as JsonValue }),
    };
    const semanticInput = {
      calculation_id: input.calculation_id,
      design_id: input.design_id,
      ...inputs,
    };
    return this.persistModelCalculation(
      "calculate_terrestrial_clutter",
      input,
      semanticInput,
      inputs,
      CLUTTER_MODEL,
      () =>
        evaluationOutcome(
          evaluateTerrestrialStatisticalClutterLoss({
            frequencyGigahertz: input.frequency_ghz,
            pathLengthKilometers: input.path_length_km,
            percentageLocations: input.percentage_locations,
            clutteredTerminalCount: input.cluttered_terminal_count,
            ...(input.environment === undefined ? {} : { environment: input.environment }),
            ...(input.terminal_height_condition === undefined
              ? {}
              : { terminalHeightCondition: input.terminal_height_condition }),
            ...(input.underlying_model_clutter_accounting === undefined
              ? {}
              : {
                  underlyingModelClutterAccounting: input.underlying_model_clutter_accounting,
                }),
            ...(provenance === undefined ? {} : { provenance }),
          }),
          CLUTTER_MODEL,
        ),
    );
  }

  async calculateStoredRfLink(input: { rf_link_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const link = requiredRfLink(state, input.rf_link_id);
    scopedScenario(this.context.scope, link.scenarioId);
    const from = requiredSite(state, link.endpointA.siteId);
    const to = requiredSite(state, link.endpointB.siteId);
    const geodesic = calculateGeodesic({
      from: {
        latitudeDegrees: from.location.latitude,
        longitudeDegrees: from.location.longitude,
      },
      to: { latitudeDegrees: to.location.latitude, longitudeDegrees: to.location.longitude },
    });
    // An unresolved frequency has no defensible substitute, so the path-loss model is not run at
    // all and the unresolved link inputs are named alongside the always-missing ones.
    const unresolvedLinkInputs = unresolvedRfLinkInputs(link);
    const freeSpace =
      link.frequencyMHz === undefined
        ? null
        : calculateFreeSpacePathLoss({
            distanceMeters: geodesic.value.distanceMeters,
            frequencyHz: link.frequencyMHz * 1_000_000,
          });
    const missingInputs = [
      ...unresolvedLinkInputs.map((path) => `rf_link.${path}`),
      "transmitter_antenna_gain_dbi",
      "receiver_antenna_gain_dbi",
      "transmitter_cable_loss_db",
      "receiver_cable_loss_db",
      "receiver_sensitivity_dbm",
      "terrain_profile",
      "propagation_model_parameters",
      "availability_model_parameters",
    ];
    return {
      rf_link: link,
      from_site: { id: from.id, name: from.name },
      to_site: { id: to.id, name: to.name },
      geodesic,
      free_space_path_loss: freeSpace,
      link_budget: null,
      availability: null,
      missing_inputs: missingInputs,
      revision: currentSnapshot(ledger).revision,
      limitation:
        freeSpace === null
          ? "No path loss was calculated because this link records unresolved engineering inputs. Resolve them on the link before requesting an RF result; nothing was assumed in their place."
          : "This result contains only spherical geodesic distance and ideal free-space path loss from the stored link. No antenna gain, receiver performance, terrain, obstruction, atmospheric, fade, or availability value is inferred.",
    };
  }

  async calculateLink(input: CalculateLinkInput): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const from = state.sites.find((candidate) => candidate.id === input.from_site_id);
    const to = state.sites.find((candidate) => candidate.id === input.to_site_id);
    if (!from) throw new McpServiceError("not_found", `Site '${input.from_site_id}' was not found`);
    if (!to) throw new McpServiceError("not_found", `Site '${input.to_site_id}' was not found`);
    scopedScenario(this.context.scope, from.scenarioId);
    scopedScenario(this.context.scope, to.scenarioId);
    if (from.scenarioId !== to.scenarioId)
      throw new McpServiceError("validation_failed", "Link endpoints must be in one scenario");
    const geodesic = calculateGeodesic({
      from: {
        latitudeDegrees: from.location.latitude,
        longitudeDegrees: from.location.longitude,
      },
      to: { latitudeDegrees: to.location.latitude, longitudeDegrees: to.location.longitude },
    });
    const freeSpace = calculateFreeSpacePathLoss({
      distanceMeters: geodesic.value.distanceMeters,
      frequencyHz: input.frequency_mhz * 1_000_000,
    });
    const budget = calculateLinkBudget({
      transmitPowerDbm: input.transmit_power_dbm,
      transmitterAntennaGainDbi: input.transmitter_antenna_gain_dbi,
      receiverAntennaGainDbi: input.receiver_antenna_gain_dbi,
      pathLossDb: freeSpace.value.pathLossDb,
      ...(input.transmitter_cable_loss_db === undefined
        ? {}
        : { transmitterCableLossDb: input.transmitter_cable_loss_db }),
      ...(input.receiver_cable_loss_db === undefined
        ? {}
        : { receiverCableLossDb: input.receiver_cable_loss_db }),
      ...(input.receiver_sensitivity_dbm === undefined
        ? {}
        : { receiverSensitivityDbm: input.receiver_sensitivity_dbm }),
    });
    return {
      from_site: { id: from.id, name: from.name },
      to_site: { id: to.id, name: to.name },
      frequency_mhz: input.frequency_mhz,
      geodesic,
      free_space_path_loss: freeSpace,
      link_budget: budget,
      revision: currentSnapshot(ledger).revision,
      limitation:
        "This vertical slice is an ideal free-space scalar budget; terrain and availability models are not included.",
    };
  }
}
