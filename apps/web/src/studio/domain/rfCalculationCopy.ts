const MISSING_INPUT_MESSAGES: Readonly<Record<string, string>> = {
  terrainEvidence: "Add a complete terrain profile to calculate these results.",
  elevationsMeters: "Add the missing terrain elevations to calculate these results.",
  fadeDepthDb:
    "Add a fade margin from an approved link budget to calculate the clear-air multipath exceedance result.",
  meanTerrainExcludesTrees:
    "Confirm whether the average terrain height excludes trees before calculating the clear-air multipath exceedance result.",
  geoclimaticFactorWorstMonthPercent:
    "Add the path's climate factor before calculating the clear-air multipath exceedance result.",
  refractivityIncreaseDnd75NUnits:
    "Add the path's refractivity value before calculating the clear-air multipath exceedance result.",
  pathClearanceCondition:
    "Confirm the path-clearance condition before calculating the clear-air multipath exceedance result.",
  significantObstruction:
    "Identify the main obstruction along the path to calculate diffraction results.",
  terrainModel:
    "Ayrical RF Studio needs a terrain type before it can calculate diffraction results. Average terrain is the only supported option right now.",
  clutterTreatment:
    "Confirm whether the obstruction clearance already includes trees and buildings.",
  percentageLocations: "Choose the percentage of locations covered by the clutter estimate.",
  clutteredTerminalCount: "Choose whether one or both link endpoints are affected by clutter.",
  environment: "Choose the environment around the affected endpoint.",
  terminalHeightCondition:
    "Confirm whether each antenna is above the surrounding trees and buildings.",
  underlyingModelClutterAccounting:
    "Confirm whether another calculation already includes loss from trees and buildings.",
};

export const CALCULATION_FAILED_MESSAGE =
  "Try the calculation again. If the problem continues, save the project and report the issue.";

/** Translate a durable audit path into copy suitable for the normal product UI. */
export function missingCalculationInputMessage(path: string): string {
  const field = path.split(".").at(-1) ?? path;
  return (
    MISSING_INPUT_MESSAGES[field] ??
    "Add the missing link information before calculating these results."
  );
}

/** Keep the explanation while hiding machine-oriented warning identifiers. */
export function calculationWarningMessage(warning: string): string {
  return warning.replace(/^[A-Z][A-Z0-9_]+:\s*/, "");
}
