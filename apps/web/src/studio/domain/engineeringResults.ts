import type { JsonValue, RfModelIdentity } from "@ayrical-rf/project-core";
import {
  type DataProvenance,
  evaluateAverageTerrainDiffractionLoss,
  evaluateMultipathNonSelectiveOutage,
  evaluateTerrestrialStatisticalClutterLoss,
  ITU_R_P530_19,
  ITU_R_P2108_1,
  type ObstructionClutterTreatment,
  type P530DiffractionTerrain,
  type P530PathClearanceCondition,
  type TerminalHeightCondition,
  type TerrestrialClutterEnvironment,
  type UnderlyingClutterAccounting,
} from "@ayrical-rf/rf-core";
import type { RfModelAttempt } from "@ayrical-rf/rf-project";

export interface LinkTerrainEngineeringEvidence {
  readonly transmitterAntennaAltitudeMetersAmsl: number;
  readonly receiverAntennaAltitudeMetersAmsl: number;
  readonly meanTerrainElevationMetersAmsl: number;
  readonly significantObstruction?: {
    readonly distanceFromTransmitterKilometers: number;
    readonly distanceToReceiverKilometers: number;
    readonly pathClearanceMeters: number;
  };
  readonly provenance: readonly DataProvenance[];
}

export interface LinkEngineeringContext {
  readonly frequencyGigahertz: number;
  readonly pathLengthKilometers: number;
  readonly terrain?: LinkTerrainEngineeringEvidence;
}

export interface LinkEngineeringExplicitInputs {
  readonly multipath?: {
    readonly fadeDepthDb?: number;
    readonly meanTerrainExcludesTrees?: boolean;
    readonly geoclimaticFactorWorstMonthPercent?: number;
    readonly refractivityIncreaseDnd75NUnits?: number;
    readonly pathClearanceCondition?: P530PathClearanceCondition;
    readonly provenance?: readonly DataProvenance[];
  };
  readonly diffraction?: {
    readonly terrainModel?: P530DiffractionTerrain;
    readonly clutterTreatment?: ObstructionClutterTreatment;
    readonly provenance?: readonly DataProvenance[];
  };
  readonly clutter?: {
    readonly percentageLocations?: number;
    readonly clutteredTerminalCount?: 1 | 2;
    readonly environment?: TerrestrialClutterEnvironment;
    readonly terminalHeightCondition?: TerminalHeightCondition;
    readonly underlyingModelClutterAccounting?: UnderlyingClutterAccounting;
    readonly provenance?: readonly DataProvenance[];
  };
}

export interface EngineeringRequiredInput {
  readonly field: string;
  readonly label: string;
}

export interface EngineeringResultPresentation {
  readonly id: "multipath" | "diffraction" | "clutter";
  readonly title: string;
  readonly recommendation: string;
  readonly sourceUri: string;
  readonly status: "calculated" | "missing-input" | "unsupported";
  readonly primaryValue: string;
  readonly explanation: string;
  readonly requiredInputs: readonly EngineeringRequiredInput[];
  readonly warnings: readonly string[];
  readonly assumptions: readonly string[];
  readonly provenance: readonly DataProvenance[];
  readonly outputs?: Record<string, JsonValue>;
}

export interface EngineeringModelAudit {
  readonly model: RfModelIdentity;
  readonly inputs: Record<string, JsonValue>;
  readonly attempt: RfModelAttempt;
}

const RF_CORE_IMPLEMENTATION = "@ayrical-rf/rf-core@0.1.0";

const engineeringModels: Readonly<Record<EngineeringResultPresentation["id"], RfModelIdentity>> = {
  multipath: {
    id: "itu-r-p530-multipath",
    version: ITU_R_P530_19.revision,
    implementation: RF_CORE_IMPLEMENTATION,
  },
  diffraction: {
    id: "average-terrain-diffraction",
    version: ITU_R_P530_19.revision,
    implementation: RF_CORE_IMPLEMENTATION,
  },
  clutter: {
    id: "terrestrial-statistical-clutter",
    version: ITU_R_P2108_1.revision,
    implementation: RF_CORE_IMPLEMENTATION,
  },
};

function jsonRecord(value: unknown): Record<string, JsonValue> {
  return JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>;
}

const labels: Readonly<Record<string, string>> = {
  terrainEvidence: "verified terrain profile and antenna elevations",
  fadeDepthDb: "flat fade depth or fade margin (dB) from an approved link budget",
  meanTerrainExcludesTrees: "confirmation that mean terrain elevation excludes trees",
  geoclimaticFactorWorstMonthPercent: "average-worst-month geoclimatic factor K (%)",
  refractivityIncreaseDnd75NUnits: "dN75 refractivity increase (N-units)",
  pathClearanceCondition: "grazing-clearance condition at k = 1.33",
  significantObstruction: "significant obstruction and its path distances",
  terrainModel: "terrain geometry classification (only average terrain is supported)",
  clutterTreatment: "confirmation that obstruction clearance includes surface clutter",
  percentageLocations: "percentage of locations (strictly between 0 and 100)",
  clutteredTerminalCount: "number of cluttered terminals (one or two)",
  environment: "terminal environment (urban/suburban applicability)",
  terminalHeightCondition: "terminal height relative to representative clutter",
  underlyingModelClutterAccounting: "whether the underlying model already includes clutter",
};

function required(fields: readonly string[]): EngineeringRequiredInput[] {
  return fields.map((field) => ({ field, label: labels[field] ?? field }));
}

function warningMessages(
  warnings: readonly { readonly code: string; readonly message: string }[],
): string[] {
  return warnings.map(({ code, message }) => `${code}: ${message}`);
}

function missingPresentation(
  id: EngineeringResultPresentation["id"],
  title: string,
  recommendation: string,
  sourceUri: string,
  fields: readonly string[],
  explanation: string,
): EngineeringResultPresentation {
  return {
    id,
    title,
    recommendation,
    sourceUri,
    status: "missing-input",
    primaryValue: "Not calculated",
    explanation,
    requiredInputs: required(fields),
    warnings: [],
    assumptions: [],
    provenance: [],
  };
}

function multipathPresentation(
  context: LinkEngineeringContext,
  inputs: LinkEngineeringExplicitInputs["multipath"],
): EngineeringResultPresentation {
  if (!context.terrain)
    return missingPresentation(
      "multipath",
      "Clear-air multipath",
      ITU_R_P530_19.revision,
      ITU_R_P530_19.sourceUri,
      [
        "terrainEvidence",
        ...(inputs?.fadeDepthDb === undefined ? ["fadeDepthDb"] : []),
        ...(inputs?.meanTerrainExcludesTrees === undefined ? ["meanTerrainExcludesTrees"] : []),
        ...(inputs?.geoclimaticFactorWorstMonthPercent === undefined
          ? ["geoclimaticFactorWorstMonthPercent"]
          : []),
        ...(inputs?.refractivityIncreaseDnd75NUnits === undefined
          ? ["refractivityIncreaseDnd75NUnits"]
          : []),
        ...(inputs?.pathClearanceCondition === undefined ? ["pathClearanceCondition"] : []),
      ],
      "P.530 deep non-selective average-worst-month outage requires path geometry, climate, and a sourced flat fade depth.",
    );
  if (inputs?.fadeDepthDb === undefined)
    return missingPresentation(
      "multipath",
      "Clear-air multipath",
      ITU_R_P530_19.revision,
      ITU_R_P530_19.sourceUri,
      [
        "fadeDepthDb",
        ...(inputs?.meanTerrainExcludesTrees === undefined ? ["meanTerrainExcludesTrees"] : []),
        ...(inputs?.geoclimaticFactorWorstMonthPercent === undefined
          ? ["geoclimaticFactorWorstMonthPercent"]
          : []),
        ...(inputs?.refractivityIncreaseDnd75NUnits === undefined
          ? ["refractivityIncreaseDnd75NUnits"]
          : []),
        ...(inputs?.pathClearanceCondition === undefined ? ["pathClearanceCondition"] : []),
      ],
      "The displayed free-space example margin is not an approved fade-depth input and is not used here.",
    );
  const evaluation = evaluateMultipathNonSelectiveOutage({
    frequencyGigahertz: context.frequencyGigahertz,
    pathLengthKilometers: context.pathLengthKilometers,
    fadeDepthDb: inputs.fadeDepthDb,
    transmitterAntennaAltitudeMetersAmsl: context.terrain.transmitterAntennaAltitudeMetersAmsl,
    receiverAntennaAltitudeMetersAmsl: context.terrain.receiverAntennaAltitudeMetersAmsl,
    meanTerrainElevationMetersAmsl: context.terrain.meanTerrainElevationMetersAmsl,
    ...(inputs.meanTerrainExcludesTrees === undefined
      ? {}
      : { meanTerrainExcludesTrees: inputs.meanTerrainExcludesTrees }),
    ...(inputs.geoclimaticFactorWorstMonthPercent === undefined
      ? {}
      : { geoclimaticFactorWorstMonthPercent: inputs.geoclimaticFactorWorstMonthPercent }),
    ...(inputs.refractivityIncreaseDnd75NUnits === undefined
      ? {}
      : { refractivityIncreaseDnd75NUnits: inputs.refractivityIncreaseDnd75NUnits }),
    ...(inputs.pathClearanceCondition === undefined
      ? {}
      : { pathClearanceCondition: inputs.pathClearanceCondition }),
    provenance: [...context.terrain.provenance, ...(inputs.provenance ?? [])],
  });
  if (evaluation.status !== "calculated")
    return {
      id: "multipath",
      title: "Clear-air multipath",
      recommendation: ITU_R_P530_19.revision,
      sourceUri: ITU_R_P530_19.sourceUri,
      status: evaluation.status,
      primaryValue: "Not calculated",
      explanation: evaluation.message,
      requiredInputs: required(evaluation.missingInputs),
      warnings: warningMessages(evaluation.warnings),
      assumptions: [],
      provenance: [],
    };
  return {
    id: "multipath",
    title: "Clear-air multipath",
    recommendation: ITU_R_P530_19.revision,
    sourceUri: ITU_R_P530_19.sourceUri,
    status: "calculated",
    primaryValue: `${evaluation.result.value.fadeExceedanceWorstMonthPercent.toPrecision(4)}% worst month`,
    explanation:
      "Deep non-selective clear-air fade exceedance only; not annual or total service availability.",
    requiredInputs: [],
    warnings: warningMessages(evaluation.result.warnings),
    assumptions: evaluation.result.calculation.assumptions,
    provenance: evaluation.result.provenance,
    outputs: jsonRecord(evaluation.result.value),
  };
}

function diffractionPresentation(
  context: LinkEngineeringContext,
  inputs: LinkEngineeringExplicitInputs["diffraction"],
): EngineeringResultPresentation {
  const obstruction = context.terrain?.significantObstruction;
  if (!context.terrain || !obstruction)
    return missingPresentation(
      "diffraction",
      "Diffraction screening",
      ITU_R_P530_19.revision,
      ITU_R_P530_19.sourceUri,
      [
        ...(!context.terrain ? ["terrainEvidence"] : []),
        "significantObstruction",
        ...(inputs?.terrainModel === undefined ? ["terrainModel"] : []),
        ...(inputs?.clutterTreatment === undefined ? ["clutterTreatment"] : []),
      ],
      "A verified significant obstruction and explicit terrain/clutter applicability are required.",
    );
  const evaluation = evaluateAverageTerrainDiffractionLoss({
    frequencyGigahertz: context.frequencyGigahertz,
    distanceFromTransmitterKilometers: obstruction.distanceFromTransmitterKilometers,
    distanceToReceiverKilometers: obstruction.distanceToReceiverKilometers,
    pathClearanceAboveObstructionMeters: obstruction.pathClearanceMeters,
    ...(inputs?.terrainModel === undefined ? {} : { terrainModel: inputs.terrainModel }),
    ...(inputs?.clutterTreatment === undefined
      ? {}
      : { clutterTreatment: inputs.clutterTreatment }),
    provenance: [...context.terrain.provenance, ...(inputs?.provenance ?? [])],
  });
  if (evaluation.status !== "calculated")
    return {
      id: "diffraction",
      title: "Diffraction screening",
      recommendation: ITU_R_P530_19.revision,
      sourceUri: ITU_R_P530_19.sourceUri,
      status: evaluation.status,
      primaryValue: "Not calculated",
      explanation: evaluation.message,
      requiredInputs: required(evaluation.missingInputs),
      warnings: warningMessages(evaluation.warnings),
      assumptions: [],
      provenance: [],
    };
  return {
    id: "diffraction",
    title: "Diffraction screening",
    recommendation: ITU_R_P530_19.revision,
    sourceUri: ITU_R_P530_19.sourceUri,
    status: "calculated",
    primaryValue: `${evaluation.result.value.estimatedDiffractionLossDb.toFixed(2)} dB`,
    explanation:
      "Average-terrain P.530 screening estimate; not geometry-specific P.526 diffraction.",
    requiredInputs: [],
    warnings: warningMessages(evaluation.result.warnings),
    assumptions: evaluation.result.calculation.assumptions,
    provenance: evaluation.result.provenance,
    outputs: jsonRecord(evaluation.result.value),
  };
}

function clutterPresentation(
  context: LinkEngineeringContext,
  inputs: LinkEngineeringExplicitInputs["clutter"],
): EngineeringResultPresentation {
  const missing = [
    ...(inputs?.percentageLocations === undefined ? ["percentageLocations"] : []),
    ...(inputs?.clutteredTerminalCount === undefined ? ["clutteredTerminalCount"] : []),
    ...(inputs?.environment === undefined ? ["environment"] : []),
    ...(inputs?.terminalHeightCondition === undefined ? ["terminalHeightCondition"] : []),
    ...(inputs?.underlyingModelClutterAccounting === undefined
      ? ["underlyingModelClutterAccounting"]
      : []),
  ];
  if (inputs?.percentageLocations === undefined || inputs.clutteredTerminalCount === undefined)
    return missingPresentation(
      "clutter",
      "Terminal clutter",
      ITU_R_P2108_1.revision,
      ITU_R_P2108_1.sourceUri,
      missing,
      "P.2108 statistical clutter needs an explicit location percentile, terminal count, environment, height condition, and double-counting assertion.",
    );
  const evaluation = evaluateTerrestrialStatisticalClutterLoss({
    frequencyGigahertz: context.frequencyGigahertz,
    pathLengthKilometers: context.pathLengthKilometers,
    percentageLocations: inputs.percentageLocations,
    clutteredTerminalCount: inputs.clutteredTerminalCount,
    ...(inputs.environment === undefined ? {} : { environment: inputs.environment }),
    ...(inputs.terminalHeightCondition === undefined
      ? {}
      : { terminalHeightCondition: inputs.terminalHeightCondition }),
    ...(inputs.underlyingModelClutterAccounting === undefined
      ? {}
      : { underlyingModelClutterAccounting: inputs.underlyingModelClutterAccounting }),
    ...(inputs.provenance === undefined ? {} : { provenance: inputs.provenance }),
  });
  if (evaluation.status !== "calculated")
    return {
      id: "clutter",
      title: "Terminal clutter",
      recommendation: ITU_R_P2108_1.revision,
      sourceUri: ITU_R_P2108_1.sourceUri,
      status: evaluation.status,
      primaryValue: "Not calculated",
      explanation: evaluation.message,
      requiredInputs: required(evaluation.missingInputs),
      warnings: warningMessages(evaluation.warnings),
      assumptions: [],
      provenance: [],
    };
  return {
    id: "clutter",
    title: "Terminal clutter",
    recommendation: ITU_R_P2108_1.revision,
    sourceUri: ITU_R_P2108_1.sourceUri,
    status: "calculated",
    primaryValue: `${evaluation.result.value.clutterLossDb.toFixed(2)} dB`,
    explanation: `Statistical loss not exceeded at ${inputs.percentageLocations}% of locations; not surveyed site geometry.`,
    requiredInputs: [],
    warnings: warningMessages(evaluation.result.warnings),
    assumptions: evaluation.result.calculation.assumptions,
    provenance: evaluation.result.provenance,
    outputs: jsonRecord(evaluation.result.value),
  };
}

export function buildLinkEngineeringResults(
  context: LinkEngineeringContext,
  inputs: LinkEngineeringExplicitInputs = {},
): readonly EngineeringResultPresentation[] {
  return [
    multipathPresentation(context, inputs.multipath),
    diffractionPresentation(context, inputs.diffraction),
    clutterPresentation(context, inputs.clutter),
  ];
}

function engineeringInputs(
  id: EngineeringResultPresentation["id"],
  context: LinkEngineeringContext,
  inputs: LinkEngineeringExplicitInputs,
): Record<string, JsonValue> {
  if (id === "multipath") {
    return jsonRecord({
      frequencyGigahertz: context.frequencyGigahertz,
      pathLengthKilometers: context.pathLengthKilometers,
      transmitterAntennaAltitudeMetersAmsl: context.terrain?.transmitterAntennaAltitudeMetersAmsl,
      receiverAntennaAltitudeMetersAmsl: context.terrain?.receiverAntennaAltitudeMetersAmsl,
      meanTerrainElevationMetersAmsl: context.terrain?.meanTerrainElevationMetersAmsl,
      ...inputs.multipath,
      provenance: [...(context.terrain?.provenance ?? []), ...(inputs.multipath?.provenance ?? [])],
    });
  }
  if (id === "diffraction") {
    return jsonRecord({
      frequencyGigahertz: context.frequencyGigahertz,
      distanceFromTransmitterKilometers:
        context.terrain?.significantObstruction?.distanceFromTransmitterKilometers,
      distanceToReceiverKilometers:
        context.terrain?.significantObstruction?.distanceToReceiverKilometers,
      pathClearanceAboveObstructionMeters:
        context.terrain?.significantObstruction?.pathClearanceMeters,
      ...inputs.diffraction,
      provenance: [
        ...(context.terrain?.provenance ?? []),
        ...(inputs.diffraction?.provenance ?? []),
      ],
    });
  }
  return jsonRecord({
    frequencyGigahertz: context.frequencyGigahertz,
    pathLengthKilometers: context.pathLengthKilometers,
    ...inputs.clutter,
  });
}

export function buildLinkEngineeringAudits(
  context: LinkEngineeringContext,
  inputs: LinkEngineeringExplicitInputs,
  results: readonly EngineeringResultPresentation[],
): readonly EngineeringModelAudit[] {
  return results.map((result) => ({
    model: engineeringModels[result.id],
    inputs: engineeringInputs(result.id, context, inputs),
    attempt:
      result.status === "calculated" && result.outputs
        ? {
            status: "complete",
            outputs: result.outputs,
            warnings: [...result.warnings],
          }
        : {
            status: "blocked",
            missingInputs: result.requiredInputs.map(({ field, label }) => ({
              path: `inputs.${field}`,
              reason: `Required input is missing: ${label}.`,
              requiredBy: [engineeringModels[result.id].id],
            })),
            warnings: [...result.warnings],
          },
  }));
}
