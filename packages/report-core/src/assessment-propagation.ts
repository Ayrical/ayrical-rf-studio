import {
  type RfCalculationRecord,
  type RfDesignRecord,
  type RfLink,
  sha256Checksum,
} from "@ayrical-rf/project-core";
import type { AssessmentEvidence, AssessmentMetric } from "./assessment-types.js";

export const PROPAGATION_MODEL_ID = "itu-r-p530-19-single-hop-propagation-outage";
// This report package intentionally has no RF engine dependency. This explicit
// identity whitelist mirrors PROPAGATION_OUTAGE_MODEL and the durable RF service;
// new versions/implementations require review of their output and time semantics.
const SUPPORTED_PROPAGATION_VERSION =
  "P.530-19:2025-09/sections-2.3,2.4,4,5,6.2.4,6.2.5.1,7+P.841-5:2016-09";
const SUPPORTED_PROPAGATION_IMPLEMENTATION = "@ayrical-rf/rf-core@0.1.0";
export const PROPAGATION_LIMITATION =
  "Annual BER propagation outage is not service availability. Static gas, diffraction, clutter and interference losses must already be included in the reviewed fade margin; hardware, power, routing and event-duration availability are outside this estimate.";

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function probability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
function differs(value: number, declared: number | undefined): boolean {
  return (
    declared !== undefined && Math.abs(value - declared) > Math.max(1, Math.abs(declared)) * 1e-9
  );
}

/** Read a supported complete result; convert units, never recompute the RF chain. */
export function propagationAssessment(
  record: RfCalculationRecord,
  design: RfDesignRecord | undefined,
  link: RfLink,
  internal: boolean,
): {
  contradictory: boolean;
  metrics: AssessmentMetric[];
  assumptions: AssessmentEvidence["assumptions"];
  references: AssessmentEvidence["references"];
  limitations: string[];
} {
  const invalid = {
    contradictory: true,
    metrics: [],
    assumptions: {},
    references: [],
    limitations: [
      PROPAGATION_LIMITATION,
      "Propagation values are withheld because the recorded result, prerequisites or declared design inputs are inconsistent.",
    ],
  };
  const inputs = record.inputs;
  const outputs = record.outputs;
  const estimate = object(outputs?.annualPropagationPlanningEstimate);
  const bounds = object(estimate?.probabilityBounds);
  const ber = inputs.referenceBer;
  const rain = object(inputs.rain);
  const cross = object(inputs.crossPolarization);
  const diversity = object(inputs.diversity);
  const signature = object(inputs.selectiveSignature);
  const frequency = inputs.frequencyGigahertz;
  const distance = inputs.pathLengthKilometers;
  if (
    record.model.id !== PROPAGATION_MODEL_ID ||
    record.model.version !== SUPPORTED_PROPAGATION_VERSION ||
    record.model.implementation !== SUPPORTED_PROPAGATION_IMPLEMENTATION ||
    outputs?.scope !== "single-hop-propagation-ber-outage" ||
    outputs.serviceAvailability !== null ||
    typeof ber !== "number" ||
    !Number.isFinite(ber) ||
    ber <= 0 ||
    ber >= 1 ||
    outputs.referenceBer !== ber ||
    typeof frequency !== "number" ||
    !Number.isFinite(frequency) ||
    frequency <= 0 ||
    typeof distance !== "number" ||
    !Number.isFinite(distance) ||
    distance <= 0 ||
    inputs.parametersAtReferenceBer !== true ||
    inputs.budgetIncludesStaticLosses !== true ||
    rain?.pathBelowMeltingLayer !== true ||
    !["normalized-system-parameters", "measured-signatures"].includes(String(signature?.method)) ||
    !["single-polarization", "cochannel-horizontal-vertical"].includes(String(cross?.kind)) ||
    !["none", "vertical-space-maximum-power"].includes(String(diversity?.kind)) ||
    (cross?.kind === "cochannel-horizontal-vertical" &&
      cross.smallElevationAngleApplicable !== true) ||
    (diversity?.kind === "vertical-space-maximum-power" && diversity.overlandPath !== true) ||
    !Array.isArray(inputs.provenance) ||
    !inputs.provenance.length ||
    !object(outputs.inputs) ||
    sha256Checksum(outputs.inputs) !== sha256Checksum(inputs) ||
    record.inputChecksum !== sha256Checksum(inputs) ||
    !probability(bounds?.lower) ||
    !probability(bounds?.upper) ||
    bounds.lower > bounds.upper ||
    (estimate?.probability !== null &&
      (!probability(estimate?.probability) ||
        estimate.probability !== bounds.lower ||
        estimate.probability !== bounds.upper)) ||
    differs(frequency * 1000, design?.path.frequencyMHz) ||
    differs(frequency * 1000, link.frequencyMHz) ||
    differs(distance, design?.path.distanceKm)
  )
    return invalid;
  const polarization =
    cross?.kind === "cochannel-horizontal-vertical"
      ? "dual"
      : rain?.polarizationTiltAngleDegrees === 0
        ? "horizontal"
        : rain?.polarizationTiltAngleDegrees === 90
          ? "vertical"
          : rain?.polarizationTiltAngleDegrees === 45
            ? "circular"
            : undefined;
  if (
    [design?.path.polarization, link.polarization].some(
      (value) => value !== undefined && value !== polarization,
    )
  )
    return invalid;
  for (const value of [
    design?.endpointA.antenna.polarization,
    design?.endpointB.antenna.polarization,
  ])
    if (value !== undefined && value !== "dual" && value !== polarization) return invalid;
  const components = object(outputs.components);
  const conversion = object(object(components?.timeConversion)?.value);
  const conversionInputs = object(conversion?.inputs);
  // This projection understands this model's annual result only; a missing or altered
  // time basis must not be relabeled as annual by the presentation layer.
  if (
    conversionInputs?.from !== "average-worst-month" ||
    !object(conversion?.recommendation) ||
    object(conversion?.recommendation)?.revision !== "P.841-5"
  )
    return invalid;
  const metrics: AssessmentMetric[] =
    estimate?.probability === null
      ? [
          {
            label: "Annual BER propagation outage estimate — lower bound",
            value: bounds.lower * 100,
            unit: "%",
          },
          {
            label: "Annual BER propagation outage estimate — upper bound",
            value: bounds.upper * 100,
            unit: "%",
          },
        ]
      : [
          {
            label: "Annual BER propagation outage estimate",
            value: (estimate?.probability as number) * 100,
            unit: "%",
          },
        ];
  const assumptions: AssessmentEvidence["assumptions"] = {
    referenceBer: ber,
    propagationTimeBasis:
      "Average annual BER threshold exceedance; clear air converted from average worst month using P.841-5",
    parametersAtReferenceBer: true,
    budgetIncludesStaticLosses: true,
    "rain.pathBelowMeltingLayer": true,
    "selectiveSignature.method": String(signature?.method),
    "crossPolarization.kind": String(cross?.kind),
    "diversity.kind": String(diversity?.kind),
    frequencyGigahertz: frequency,
    pathLengthKilometers: distance,
  };
  if (typeof inputs.fadeMarginDb === "number" && Number.isFinite(inputs.fadeMarginDb))
    assumptions.fadeMarginDb = inputs.fadeMarginDb;
  if (diversity?.kind === "vertical-space-maximum-power")
    assumptions["diversity.overlandPath"] = true;
  if (cross?.kind === "cochannel-horizontal-vertical")
    assumptions["crossPolarization.smallElevationAngleApplicable"] = true;
  const references: AssessmentEvidence["references"] = inputs.provenance.flatMap((value) => {
    const source = object(value);
    if (!source) return [];
    return [
      {
        kind: "propagation-input",
        ...(typeof source.checksum === "string" ? { checksum: source.checksum } : {}),
        ...(internal
          ? {
              source: [source.name, source.version]
                .filter((value) => typeof value === "string")
                .join(" · "),
              ...(typeof source.uri === "string" ? { uri: source.uri } : {}),
            }
          : {}),
      },
    ];
  });
  return {
    contradictory: false,
    metrics,
    assumptions,
    references,
    limitations: [
      `Reference BER: ${ber}. All fade-margin, signature, C/I and XPIC inputs are declared at this same threshold.`,
      "Time basis: average annual propagation outage; clear-air average-worst-month statistics are converted using P.841-5 before combination with annual rain statistics.",
      "Recorded prerequisites: static-loss budget reviewed; rain path below melting layer; modem signature and polarization/diversity configuration explicitly supplied.",
      ...(estimate?.probability === null
        ? [
            "Only a probability interval is supported by the recorded rain/XPD time range; no point estimate is available.",
          ]
        : []),
      PROPAGATION_LIMITATION,
    ],
  };
}
