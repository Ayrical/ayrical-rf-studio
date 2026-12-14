import {
  evaluateMultipathNonSelectiveOutage,
  type MultipathNonSelectiveInput,
} from "./multipath.js";
import { evaluateRainPathAttenuation } from "./rain.js";
import { invertRainAttenuation } from "./rain-distribution.js";
import { ITU_R_P530_19, ITU_R_P841_5, type ModelNotCalculated } from "./recommendations.js";
import { calculationResult } from "./result.js";
import { calculateSelectiveFadingOutage, type SelectiveSignature } from "./selective-fading.js";
import { calculateSpaceDiversityOutage } from "./space-diversity.js";
import { convertPropagationTimePercentage } from "./time-statistics.js";
import type { DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";
import { calculateClearAirXpdOutage, calculateRainXpdOutage } from "./xpd-outage.js";

export const PROPAGATION_OUTAGE_MODEL = {
  id: "itu-r-p530-19-single-hop-propagation-outage",
  version: "P.530-19:2025-09/sections-2.3,2.4,4,5,6.2.4,6.2.5.1,7+P.841-5:2016-09",
  assumptions: [
    "Single terrestrial LOS hop; all fade, signature, C/I and XPIC parameters refer to the same stated BER threshold and modem configuration",
    "P.530 section 7 clear-air combination and rain maximum; annual statistics via P.841 global parameters",
    "The annual rain plus clear-air sum is a propagation planning estimate following P.530 section 2.4, not a joint-event measurement",
    "No event-duration, hardware, power, maintenance, traffic, routing or service-level availability model",
  ],
} as const;

export interface PropagationOutageInput {
  frequencyGigahertz: number;
  pathLengthKilometers: number;
  fadeMarginDb: number;
  referenceBer: number;
  parametersAtReferenceBer?: boolean;
  budgetIncludesStaticLosses?: boolean;
  multipath: Omit<
    MultipathNonSelectiveInput,
    "frequencyGigahertz" | "pathLengthKilometers" | "fadeDepthDb" | "provenance"
  >;
  rain: {
    rainRateExceeded001MillimetersPerHour?: number;
    pathElevationAngleDegrees: number;
    polarizationTiltAngleDegrees: number;
    pathBelowMeltingLayer?: boolean;
  };
  selectiveSignature?: SelectiveSignature;
  crossPolarization?:
    | { kind: "single-polarization" }
    | {
        kind: "cochannel-horizontal-vertical";
        guaranteedBoresightXpdDb: number;
        carrierToInterferenceAtBerDb: number;
        xpicImprovementDb: number;
        u0Db: number;
        smallElevationAngleApplicable?: boolean;
        transmitAntennas: { kind: "single" } | { kind: "dual"; verticalSeparationMeters: number };
      };
  diversity?:
    | { kind: "none" }
    | {
        kind: "vertical-space-maximum-power";
        verticalSeparationMeters: number;
        netGainDifferenceDb: number;
        overlandPath?: boolean;
      };
  provenance?: readonly DataProvenance[];
}

/** Only this scoped BER outage is combined; absence of an impairment input never means zero. */
export function evaluatePropagationOutage(input: PropagationOutageInput) {
  const validation = new ValidationCollector();
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 1, 45);
  validation.greaterThan("pathLengthKilometers", input.pathLengthKilometers, 0);
  validation.atLeast("fadeMarginDb", input.fadeMarginDb, 0);
  validation.range("referenceBer", input.referenceBer, Number.MIN_VALUE, 1);
  if (input.referenceBer === 1)
    validation.add({ field: "referenceBer", code: "OUT_OF_RANGE", message: "must be less than 1" });
  if (
    input.crossPolarization &&
    !["single-polarization", "cochannel-horizontal-vertical"].includes(input.crossPolarization.kind)
  )
    validation.add({
      field: "crossPolarization.kind",
      code: "UNSUPPORTED_VALUE",
      message: "must explicitly specify the polarization configuration",
    });
  if (input.diversity && !["none", "vertical-space-maximum-power"].includes(input.diversity.kind))
    validation.add({
      field: "diversity.kind",
      code: "UNSUPPORTED_VALUE",
      message: "unsupported diversity configuration",
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const missingInputs: string[] = [];
  if (input.parametersAtReferenceBer !== true) missingInputs.push("parametersAtReferenceBer");
  if (input.budgetIncludesStaticLosses !== true) missingInputs.push("budgetIncludesStaticLosses");
  if (input.rain.pathBelowMeltingLayer !== true) missingInputs.push("rain.pathBelowMeltingLayer");
  if (!input.selectiveSignature) missingInputs.push("selectiveSignature");
  if (!input.crossPolarization) missingInputs.push("crossPolarization");
  if (!input.diversity) missingInputs.push("diversity");
  if (
    input.diversity?.kind === "vertical-space-maximum-power" &&
    input.diversity.overlandPath !== true
  )
    missingInputs.push("diversity.overlandPath");
  if (!input.provenance?.length) missingInputs.push("provenance");
  if (input.crossPolarization?.kind === "cochannel-horizontal-vertical") {
    if (input.crossPolarization.smallElevationAngleApplicable !== true)
      missingInputs.push("crossPolarization.smallElevationAngleApplicable");
    if (![0, 90].includes(input.rain.polarizationTiltAngleDegrees))
      missingInputs.push("rain.polarizationTiltAngleDegrees (horizontal or vertical)");
  }
  const blocked = (
    reasonCode: string,
    message: string,
    fields: readonly string[],
    status: "missing-input" | "unsupported" = "missing-input",
  ): ModelNotCalculated<PropagationOutageInput> => ({
    status,
    reasonCode,
    message,
    missingInputs: fields,
    recommendations: [ITU_R_P530_19, ITU_R_P841_5],
    inputs: input,
    provenance: input.provenance ?? [],
    warnings: [],
  });
  if (missingInputs.length)
    return blocked(
      "P530_PROPAGATION_PREREQUISITES",
      "Provide reviewed applicability, modem/signature and static-budget evidence before combining propagation outage. Missing terms are not zero.",
      missingInputs,
    );
  const multipath = evaluateMultipathNonSelectiveOutage({
    ...input.multipath,
    frequencyGigahertz: input.frequencyGigahertz,
    pathLengthKilometers: input.pathLengthKilometers,
    fadeDepthDb: input.fadeMarginDb,
    ...(input.provenance ? { provenance: input.provenance } : {}),
  });
  if (multipath.status !== "calculated")
    return blocked(
      multipath.reasonCode,
      multipath.message,
      multipath.missingInputs.map((field) => `multipath.${field}`),
      multipath.status,
    );
  const rain = evaluateRainPathAttenuation({
    frequencyGigahertz: input.frequencyGigahertz,
    pathLengthKilometers: input.pathLengthKilometers,
    pathElevationAngleDegrees: input.rain.pathElevationAngleDegrees,
    polarizationTiltAngleDegrees: input.rain.polarizationTiltAngleDegrees,
    ...(input.rain.rainRateExceeded001MillimetersPerHour === undefined
      ? {}
      : {
          rainRateExceeded001MillimetersPerHour: input.rain.rainRateExceeded001MillimetersPerHour,
        }),
    precipitationPhase: "liquid-rain-only",
    exceedancePercentage: 0.01,
    ...(input.provenance ? { provenance: input.provenance } : {}),
  });
  if (rain.status !== "calculated")
    return blocked(
      rain.reasonCode,
      rain.message,
      rain.missingInputs.map((field) => `rain.${field}`),
      rain.status,
    );
  // The prerequisite gate narrows at runtime; no nominal modem signatures are inferred.
  const signature = input.selectiveSignature as SelectiveSignature;
  const p0 = multipath.result.value.multipathOccurrenceFactorWorstMonthPercent;
  const selective = calculateSelectiveFadingOutage({
    pathLengthKilometers: input.pathLengthKilometers,
    occurrenceFactorWorstMonthPercent: p0,
    signature,
    ...(input.provenance ? { provenance: input.provenance } : {}),
  });
  const rainOutage = invertRainAttenuation({
    frequencyGigahertz: input.frequencyGigahertz,
    attenuation001Db: rain.result.value.attenuationExceeded001Db,
    fadeMarginDb: input.fadeMarginDb,
  });
  const cross = input.crossPolarization;
  const clearAirXpd =
    cross?.kind === "cochannel-horizontal-vertical"
      ? calculateClearAirXpdOutage({
          ...(input.provenance ? { provenance: input.provenance } : {}),
          occurrenceFactorWorstMonthPercent: p0,
          guaranteedBoresightXpdDb: cross.guaranteedBoresightXpdDb,
          carrierToInterferenceAtBerDb: cross.carrierToInterferenceAtBerDb,
          xpicImprovementDb: cross.xpicImprovementDb,
          transmitAntennas:
            cross.transmitAntennas.kind === "single"
              ? cross.transmitAntennas
              : {
                  ...cross.transmitAntennas,
                  wavelengthMeters: 0.299792458 / input.frequencyGigahertz,
                },
        })
      : null;
  // P.530 section 4.2.1 advises circular CPA for the XPD relation, even for H/V systems.
  const circularRain =
    cross?.kind === "cochannel-horizontal-vertical"
      ? evaluateRainPathAttenuation({
          ...rain.result.value.inputs,
          polarizationTiltAngleDegrees: 45,
          rainRateExceeded001MillimetersPerHour: input.rain
            .rainRateExceeded001MillimetersPerHour as number,
          precipitationPhase: "liquid-rain-only",
          exceedancePercentage: 0.01,
          ...(input.provenance ? { provenance: input.provenance } : {}),
        })
      : null;
  if (circularRain && circularRain.status !== "calculated")
    return blocked(
      circularRain.reasonCode,
      circularRain.message,
      circularRain.missingInputs,
      circularRain.status,
    );
  const rainXpd =
    cross?.kind === "cochannel-horizontal-vertical"
      ? calculateRainXpdOutage({
          ...(input.provenance ? { provenance: input.provenance } : {}),
          frequencyGigahertz: input.frequencyGigahertz,
          attenuation001Db:
            circularRain?.status === "calculated"
              ? circularRain.result.value.attenuationExceeded001Db
              : Number.NaN,
          u0Db: cross.u0Db,
          carrierToInterferenceAtBerDb: cross.carrierToInterferenceAtBerDb,
          xpicImprovementDb: cross.xpicImprovementDb,
        })
      : null;
  const diversity =
    input.diversity?.kind === "vertical-space-maximum-power"
      ? calculateSpaceDiversityOutage({
          ...(input.provenance ? { provenance: input.provenance } : {}),
          frequencyGigahertz: input.frequencyGigahertz,
          pathLengthKilometers: input.pathLengthKilometers,
          occurrenceFactorWorstMonthPercent: p0,
          verticalSeparationMeters: input.diversity.verticalSeparationMeters,
          netGainDifferenceDb: input.diversity.netGainDifferenceDb,
          overlandPath: input.diversity.overlandPath === true,
          fadeMarginDb: input.fadeMarginDb,
          nonSelectiveOutageProbability:
            multipath.result.value.nonSelectiveOutageProbabilityWorstMonth,
          selectiveOutageProbability: selective.value.outageProbabilityWorstMonth,
        })
      : null;
  const clearAirWorstMonth = diversity
    ? diversity.value.outageProbabilityWorstMonth +
      (clearAirXpd?.value.outageProbabilityWorstMonth ?? 0) / diversity.value.improvementFactor
    : multipath.result.value.nonSelectiveOutageProbabilityWorstMonth +
      selective.value.outageProbabilityWorstMonth +
      (clearAirXpd?.value.outageProbabilityWorstMonth ?? 0);
  validation.range("calculated.clearAirWorstMonth", clearAirWorstMonth, 0, 1);
  validation.throwIfAny();
  const conversion = convertPropagationTimePercentage({
    ...(input.provenance ? { provenance: input.provenance } : {}),
    percentage: clearAirWorstMonth * 100,
    from: "average-worst-month",
  });
  const clearAirAnnual = conversion.value.annualPercent / 100;
  const rainAnnual = {
    lower: Math.max(
      rainOutage.annualProbabilityBounds.lower,
      rainXpd?.value.annualProbabilityBounds.lower ?? 0,
    ),
    upper: Math.max(
      rainOutage.annualProbabilityBounds.upper,
      rainXpd?.value.annualProbabilityBounds.upper ?? 0,
    ),
  };
  const annualPlanningBounds = {
    lower: Math.min(1, clearAirAnnual + rainAnnual.lower),
    upper: Math.min(1, clearAirAnnual + rainAnnual.upper),
  };
  const annualUnionEventBounds = {
    lower: Math.max(clearAirAnnual, rainAnnual.lower),
    upper: Math.min(1, clearAirAnnual + rainAnnual.upper),
  };
  const result = calculationResult(
    {
      scope: "single-hop-propagation-ber-outage" as const,
      referenceBer: input.referenceBer,
      inputs: input,
      components: {
        multipath: multipath.result,
        selective,
        rainAttenuation: rain.result,
        circularRainAttenuationForXpd:
          circularRain?.status === "calculated" ? circularRain.result : null,
        rainOutage,
        clearAirXpd,
        rainXpd,
        diversity,
        timeConversion: conversion,
      },
      clearAir: {
        averageWorstMonthProbability: clearAirWorstMonth,
        averageAnnualProbability: clearAirAnnual,
        combination: "P.530-19 equation (177)",
      },
      rain: {
        averageAnnualProbabilityBounds: rainAnnual,
        combination: "P.530-19 section 7 maximum of rain fade and rain XPD",
      },
      annualPropagationPlanningEstimate: {
        probability:
          annualPlanningBounds.lower === annualPlanningBounds.upper
            ? annualPlanningBounds.lower
            : null,
        probabilityBounds: annualPlanningBounds,
        combination: "P.530-19 section 2.4 sum after P.841 annual conversion",
      },
      annualUnionEventProbabilityBounds: annualUnionEventBounds,
      serviceAvailability: null,
      excludedEffects: [
        "Hardware, power, maintenance and network failures",
        "Traffic, routing and capacity thresholds",
        "Event duration and G.826 availability-state definitions",
        "Wet snow, melting-layer interception and above-rain-layer paths",
        "Diversity configurations other than the explicitly selected method",
      ],
    },
    PROPAGATION_OUTAGE_MODEL,
    input.provenance,
    [
      ...multipath.result.warnings,
      ...rain.result.warnings,
      ...(rainXpd?.warnings ?? []),
      {
        code: "PROPAGATION_OUTAGE_NOT_SERVICE_AVAILABILITY",
        severity: "warning" as const,
        message:
          "This is a BER exceedance planning estimate, not service availability. Static gas/diffraction/clutter and interference losses must already be included in the supplied fade margin.",
      },
    ],
  );
  return { status: "calculated" as const, result };
}
