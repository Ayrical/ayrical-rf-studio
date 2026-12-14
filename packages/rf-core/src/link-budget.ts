import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export interface LinkBudgetInput {
  readonly transmitPowerDbm: number;
  readonly transmitterCableLossDb?: number;
  readonly transmitterMiscellaneousLossDb?: number;
  readonly transmitterAntennaGainDbi: number;
  readonly pathLossDb: number;
  readonly receiverAntennaGainDbi: number;
  readonly receiverCableLossDb?: number;
  readonly receiverMiscellaneousLossDb?: number;
  readonly receiverSensitivityDbm?: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface LinkBudgetValue {
  readonly effectiveIsotropicRadiatedPowerDbm: number;
  readonly receivedPowerDbm: number;
  readonly fadeMarginDb: number | null;
  readonly meetsReceiverSensitivity: boolean | null;
  readonly totalSystemLossDb: number;
}

/** Calculates a scalar link budget. Loss inputs are non-negative magnitudes. */
export function calculateLinkBudget(input: LinkBudgetInput): CalculationResult<LinkBudgetValue> {
  const validation = new ValidationCollector();
  validation.finite("transmitPowerDbm", input.transmitPowerDbm);
  validation.finite("transmitterAntennaGainDbi", input.transmitterAntennaGainDbi);
  validation.finite("receiverAntennaGainDbi", input.receiverAntennaGainDbi);
  validation.atLeast("pathLossDb", input.pathLossDb, 0);
  const losses: ReadonlyArray<readonly [string, number | undefined]> = [
    ["transmitterCableLossDb", input.transmitterCableLossDb],
    ["transmitterMiscellaneousLossDb", input.transmitterMiscellaneousLossDb],
    ["receiverCableLossDb", input.receiverCableLossDb],
    ["receiverMiscellaneousLossDb", input.receiverMiscellaneousLossDb],
  ];
  for (const [field, value] of losses) {
    if (value !== undefined) validation.atLeast(field, value, 0);
  }
  if (input.receiverSensitivityDbm !== undefined) {
    validation.finite("receiverSensitivityDbm", input.receiverSensitivityDbm);
  }
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  const transmitterCableLossDb = input.transmitterCableLossDb ?? 0;
  const transmitterMiscellaneousLossDb = input.transmitterMiscellaneousLossDb ?? 0;
  const receiverCableLossDb = input.receiverCableLossDb ?? 0;
  const receiverMiscellaneousLossDb = input.receiverMiscellaneousLossDb ?? 0;
  const effectiveIsotropicRadiatedPowerDbm =
    input.transmitPowerDbm -
    transmitterCableLossDb -
    transmitterMiscellaneousLossDb +
    input.transmitterAntennaGainDbi;
  const totalSystemLossDb =
    transmitterCableLossDb +
    transmitterMiscellaneousLossDb +
    input.pathLossDb +
    receiverCableLossDb +
    receiverMiscellaneousLossDb;
  const receivedPowerDbm =
    effectiveIsotropicRadiatedPowerDbm -
    input.pathLossDb +
    input.receiverAntennaGainDbi -
    receiverCableLossDb -
    receiverMiscellaneousLossDb;
  const fadeMarginDb =
    input.receiverSensitivityDbm === undefined
      ? null
      : receivedPowerDbm - input.receiverSensitivityDbm;

  return calculationResult(
    {
      effectiveIsotropicRadiatedPowerDbm,
      receivedPowerDbm,
      fadeMarginDb,
      meetsReceiverSensitivity: fadeMarginDb === null ? null : fadeMarginDb >= 0,
      totalSystemLossDb,
    },
    {
      id: "scalar-link-budget",
      version: "1.0.0",
      assumptions: [
        "All dB losses are entered as non-negative magnitudes",
        "Antenna gains are relative to an isotropic radiator (dBi)",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}
