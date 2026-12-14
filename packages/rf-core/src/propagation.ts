import {
  MAXIMUM_REQUIRED_FRESNEL_CLEARANCE_RATIO,
  SPEED_OF_LIGHT_METERS_PER_SECOND,
} from "./constants.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export interface FreeSpacePathLossInput {
  readonly distanceMeters: number;
  readonly frequencyHz: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface FreeSpacePathLossValue {
  readonly pathLossDb: number;
  readonly wavelengthMeters: number;
}

/** Calculates ideal, unobstructed, far-field free-space path loss. */
export function calculateFreeSpacePathLoss(
  input: FreeSpacePathLossInput,
): CalculationResult<FreeSpacePathLossValue> {
  const validation = new ValidationCollector();
  validation.greaterThan("distanceMeters", input.distanceMeters, 0);
  validation.greaterThan("frequencyHz", input.frequencyHz, 0);
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  const wavelengthMeters = SPEED_OF_LIGHT_METERS_PER_SECOND / input.frequencyHz;
  const pathLossDb = 20 * Math.log10((4 * Math.PI * input.distanceMeters) / wavelengthMeters);
  const warnings = [...missingProvenanceWarning(input.provenance)];
  if (input.distanceMeters <= wavelengthMeters / (4 * Math.PI)) {
    warnings.push({
      code: "FSPL_NON_POSITIVE_LOSS",
      severity: "warning",
      field: "distanceMeters",
      message:
        "Distance is at or below wavelength/(4π), so ideal free-space path loss is non-positive. This is not a far-field boundary; applicability above it still depends on antenna geometry and separation.",
    });
  }

  return calculationResult(
    { pathLossDb, wavelengthMeters },
    {
      id: "free-space-path-loss",
      version: "1.0.0",
      assumptions: [
        "Unobstructed far-field propagation in vacuum",
        "The non-positive-loss warning threshold does not establish far-field applicability",
      ],
    },
    input.provenance,
    warnings,
  );
}

export interface FresnelClearanceInput {
  readonly frequencyHz: number;
  readonly distanceFromTransmitterMeters: number;
  readonly distanceToReceiverMeters: number;
  readonly availableClearanceMeters: number;
  /** Positive integer Fresnel-zone ordinal. Defaults to 1. */
  readonly zoneNumber?: number;
  /** Planning-policy multiplier from 0 through 3, inclusive. Defaults to 0.6. */
  readonly requiredClearanceRatio?: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface FresnelClearanceValue {
  readonly radiusMeters: number;
  readonly wavelengthMeters: number;
  readonly clearanceRatio: number;
  readonly clearancePercent: number;
  readonly requiredClearanceMeters: number;
  readonly clearanceDeficitMeters: number;
  readonly meetsRequiredClearance: boolean;
}

/** Calculates Fresnel-zone radius and the available clearance at one point on a path. */
export function calculateFresnelClearance(
  input: FresnelClearanceInput,
): CalculationResult<FresnelClearanceValue> {
  const validation = new ValidationCollector();
  validation.greaterThan("frequencyHz", input.frequencyHz, 0);
  validation.greaterThan("distanceFromTransmitterMeters", input.distanceFromTransmitterMeters, 0);
  validation.greaterThan("distanceToReceiverMeters", input.distanceToReceiverMeters, 0);
  validation.finite("availableClearanceMeters", input.availableClearanceMeters);
  if (input.zoneNumber !== undefined) {
    validation.greaterThan("zoneNumber", input.zoneNumber, 0);
    if (Number.isFinite(input.zoneNumber) && !Number.isInteger(input.zoneNumber)) {
      validation.add({
        field: "zoneNumber",
        code: "NOT_INTEGER",
        message: "must be a positive integer",
        value: input.zoneNumber,
      });
    }
  }
  if (input.requiredClearanceRatio !== undefined) {
    validation.range(
      "requiredClearanceRatio",
      input.requiredClearanceRatio,
      0,
      MAXIMUM_REQUIRED_FRESNEL_CLEARANCE_RATIO,
    );
  }
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  const wavelengthMeters = SPEED_OF_LIGHT_METERS_PER_SECOND / input.frequencyHz;
  const zoneNumber = input.zoneNumber ?? 1;
  const requiredClearanceRatio = input.requiredClearanceRatio ?? 0.6;
  const radiusMeters = Math.sqrt(
    (zoneNumber *
      wavelengthMeters *
      input.distanceFromTransmitterMeters *
      input.distanceToReceiverMeters) /
      (input.distanceFromTransmitterMeters + input.distanceToReceiverMeters),
  );
  const clearanceRatio = input.availableClearanceMeters / radiusMeters;
  const requiredClearanceMeters = radiusMeters * requiredClearanceRatio;

  return calculationResult(
    {
      radiusMeters,
      wavelengthMeters,
      clearanceRatio,
      clearancePercent: clearanceRatio * 100,
      requiredClearanceMeters,
      clearanceDeficitMeters: Math.max(0, requiredClearanceMeters - input.availableClearanceMeters),
      meetsRequiredClearance: input.availableClearanceMeters >= requiredClearanceMeters,
    },
    {
      id: "fresnel-zone-clearance",
      version: "1.0.0",
      assumptions: [
        `Fresnel zone number ${zoneNumber}`,
        `Required clearance is ${requiredClearanceRatio * 100}% of the zone radius`,
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}
