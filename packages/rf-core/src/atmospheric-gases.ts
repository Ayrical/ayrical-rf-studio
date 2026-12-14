import { OXYGEN_LINES, WATER_VAPOUR_LINES } from "./itu-r-p676-data.js";
import { ITU_R_P676_13, type RecommendationReference } from "./recommendations.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import type { CalculationResult, DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export interface GaseousAttenuationInput {
  /** Annex 1 is specified from 1 GHz through 1 000 GHz. */
  readonly frequencyGigahertz: number;
  readonly temperatureKelvin: number;
  /** Dry-air pressure p, not total barometric pressure (which is p + e). */
  readonly dryAirPressureHectopascals: number;
  /** Supply exactly one water-vapour representation. */
  readonly waterVapourPartialPressureHectopascals?: number;
  /** Supply exactly one water-vapour representation. */
  readonly waterVapourDensityGramsPerCubicMeter?: number;
  readonly provenance?: readonly DataProvenance[];
}

export interface NormalizedGaseousAttenuationInputs {
  readonly frequencyGigahertz: number;
  readonly temperatureKelvin: number;
  readonly dryAirPressureHectopascals: number;
  readonly waterVapourPartialPressureHectopascals: number;
  readonly waterVapourDensityGramsPerCubicMeter: number;
  readonly suppliedWaterVapourInput: "density" | "partial-pressure";
}

export interface GaseousSpecificAttenuationValue {
  readonly recommendation: RecommendationReference;
  readonly inputs: NormalizedGaseousAttenuationInputs;
  readonly dryAirSpecificAttenuationDbPerKilometer: number;
  readonly waterVapourSpecificAttenuationDbPerKilometer: number;
  readonly totalSpecificAttenuationDbPerKilometer: number;
  readonly dryAirImaginaryRefractivity: number;
  readonly waterVapourImaginaryRefractivity: number;
}

export interface TerrestrialGaseousAttenuationInput extends GaseousAttenuationInput {
  readonly pathLengthKilometers: number;
}

export interface TerrestrialGaseousAttenuationValue extends GaseousSpecificAttenuationValue {
  readonly pathLengthKilometers: number;
  readonly dryAirPathAttenuationDb: number;
  readonly waterVapourPathAttenuationDb: number;
  readonly totalPathAttenuationDb: number;
}

interface SpecificAttenuationComponents {
  readonly normalizedInputs: NormalizedGaseousAttenuationInputs;
  readonly dryAirImaginaryRefractivity: number;
  readonly waterVapourImaginaryRefractivity: number;
  readonly dryAirSpecificAttenuationDbPerKilometer: number;
  readonly waterVapourSpecificAttenuationDbPerKilometer: number;
}

function validateAndNormalizeInput(
  input: GaseousAttenuationInput,
): NormalizedGaseousAttenuationInputs {
  const validation = new ValidationCollector();
  validation.range("frequencyGigahertz", input.frequencyGigahertz, 1, 1_000);
  validation.greaterThan("temperatureKelvin", input.temperatureKelvin, 0);
  validation.atLeast("dryAirPressureHectopascals", input.dryAirPressureHectopascals, 0);

  const hasPartialPressure = input.waterVapourPartialPressureHectopascals !== undefined;
  const hasDensity = input.waterVapourDensityGramsPerCubicMeter !== undefined;
  if (hasPartialPressure === hasDensity) {
    validation.add({
      field: "waterVapourPartialPressureHectopascals,waterVapourDensityGramsPerCubicMeter",
      code: "EXACTLY_ONE_REQUIRED",
      message: "exactly one water-vapour partial pressure or density value must be supplied",
    });
  }
  if (input.waterVapourPartialPressureHectopascals !== undefined) {
    validation.atLeast(
      "waterVapourPartialPressureHectopascals",
      input.waterVapourPartialPressureHectopascals,
      0,
    );
  }
  if (input.waterVapourDensityGramsPerCubicMeter !== undefined) {
    validation.atLeast(
      "waterVapourDensityGramsPerCubicMeter",
      input.waterVapourDensityGramsPerCubicMeter,
      0,
    );
  }
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  if (input.waterVapourDensityGramsPerCubicMeter !== undefined) {
    return {
      frequencyGigahertz: input.frequencyGigahertz,
      temperatureKelvin: input.temperatureKelvin,
      dryAirPressureHectopascals: input.dryAirPressureHectopascals,
      waterVapourPartialPressureHectopascals:
        (input.waterVapourDensityGramsPerCubicMeter * input.temperatureKelvin) / 216.7,
      waterVapourDensityGramsPerCubicMeter: input.waterVapourDensityGramsPerCubicMeter,
      suppliedWaterVapourInput: "density",
    };
  }

  const partialPressure = input.waterVapourPartialPressureHectopascals as number;
  return {
    frequencyGigahertz: input.frequencyGigahertz,
    temperatureKelvin: input.temperatureKelvin,
    dryAirPressureHectopascals: input.dryAirPressureHectopascals,
    waterVapourPartialPressureHectopascals: partialPressure,
    waterVapourDensityGramsPerCubicMeter: (216.7 * partialPressure) / input.temperatureKelvin,
    suppliedWaterVapourInput: "partial-pressure",
  };
}

function lineShape(
  frequencyGigahertz: number,
  lineFrequencyGigahertz: number,
  widthGigahertz: number,
  interferenceCorrection: number,
): number {
  const lowerOffset = lineFrequencyGigahertz - frequencyGigahertz;
  const upperOffset = lineFrequencyGigahertz + frequencyGigahertz;
  return (
    (frequencyGigahertz / lineFrequencyGigahertz) *
    ((widthGigahertz - interferenceCorrection * lowerOffset) /
      (lowerOffset * lowerOffset + widthGigahertz * widthGigahertz) +
      (widthGigahertz - interferenceCorrection * upperOffset) /
        (upperOffset * upperOffset + widthGigahertz * widthGigahertz))
  );
}

function calculateComponents(input: GaseousAttenuationInput): SpecificAttenuationComponents {
  const normalizedInputs = validateAndNormalizeInput(input);
  const {
    frequencyGigahertz: frequency,
    temperatureKelvin: temperature,
    dryAirPressureHectopascals: dryPressure,
    waterVapourPartialPressureHectopascals: vapourPressure,
  } = normalizedInputs;
  const theta = 300 / temperature;

  let oxygenLineSum = 0;
  for (const [lineFrequency, a1, a2, a3, a4, a5, a6] of OXYGEN_LINES) {
    const strength = a1 * 1e-7 * dryPressure * theta ** 3 * Math.exp(a2 * (1 - theta));
    const unmodifiedWidth =
      a3 * 1e-4 * (dryPressure * theta ** (0.8 - a4) + 1.1 * vapourPressure * theta);
    const width = Math.sqrt(unmodifiedWidth ** 2 + 2.25e-6);
    const interference = (a5 + a6 * theta) * 1e-4 * (dryPressure + vapourPressure) * theta ** 0.8;
    oxygenLineSum += strength * lineShape(frequency, lineFrequency, width, interference);
  }

  let waterVapourLineSum = 0;
  for (const [lineFrequency, b1, b2, b3, b4, b5, b6] of WATER_VAPOUR_LINES) {
    const strength = b1 * 1e-1 * vapourPressure * theta ** 3.5 * Math.exp(b2 * (1 - theta));
    const unmodifiedWidth =
      b3 * 1e-4 * (dryPressure * theta ** b4 + b5 * vapourPressure * theta ** b6);
    const width =
      0.535 * unmodifiedWidth +
      Math.sqrt(0.217 * unmodifiedWidth ** 2 + (2.1316e-12 * lineFrequency ** 2) / theta);
    waterVapourLineSum += strength * lineShape(frequency, lineFrequency, width, 0);
  }

  const debyeWidth = 5.6e-4 * (dryPressure + vapourPressure) * theta ** 0.8;
  const dryContinuum =
    dryPressure === 0
      ? 0
      : frequency *
        dryPressure *
        theta ** 2 *
        (6.14e-5 / (debyeWidth * (1 + (frequency / debyeWidth) ** 2)) +
          (1.4e-12 * dryPressure * theta ** 1.5) / (1 + 1.9e-5 * frequency ** 1.5));
  const dryAirImaginaryRefractivity = oxygenLineSum + dryContinuum;
  const waterVapourImaginaryRefractivity = waterVapourLineSum;
  const dryAirSpecificAttenuationDbPerKilometer = 0.182 * frequency * dryAirImaginaryRefractivity;
  const waterVapourSpecificAttenuationDbPerKilometer =
    0.182 * frequency * waterVapourImaginaryRefractivity;
  const outputValidation = new ValidationCollector();
  outputValidation.finite(
    "calculated.dryAirSpecificAttenuationDbPerKilometer",
    dryAirSpecificAttenuationDbPerKilometer,
  );
  outputValidation.finite(
    "calculated.waterVapourSpecificAttenuationDbPerKilometer",
    waterVapourSpecificAttenuationDbPerKilometer,
  );
  outputValidation.throwIfAny();

  return {
    normalizedInputs,
    dryAirImaginaryRefractivity,
    waterVapourImaginaryRefractivity,
    dryAirSpecificAttenuationDbPerKilometer,
    waterVapourSpecificAttenuationDbPerKilometer,
  };
}

function specificValue(components: SpecificAttenuationComponents): GaseousSpecificAttenuationValue {
  return {
    recommendation: ITU_R_P676_13,
    inputs: components.normalizedInputs,
    dryAirSpecificAttenuationDbPerKilometer: components.dryAirSpecificAttenuationDbPerKilometer,
    waterVapourSpecificAttenuationDbPerKilometer:
      components.waterVapourSpecificAttenuationDbPerKilometer,
    totalSpecificAttenuationDbPerKilometer:
      components.dryAirSpecificAttenuationDbPerKilometer +
      components.waterVapourSpecificAttenuationDbPerKilometer,
    dryAirImaginaryRefractivity: components.dryAirImaginaryRefractivity,
    waterVapourImaginaryRefractivity: components.waterVapourImaginaryRefractivity,
  };
}

/** ITU-R P.676-13 Annex 1 equations (1)-(9), line-by-line specific attenuation. */
export function calculateGaseousSpecificAttenuation(
  input: GaseousAttenuationInput,
): CalculationResult<GaseousSpecificAttenuationValue> {
  return calculationResult(
    specificValue(calculateComponents(input)),
    {
      id: "itu-r-p676-13-specific-gaseous-attenuation",
      version: "P.676-13:2022-08/annex-1/equations-1-9",
      assumptions: [
        "Line-by-line oxygen, dry-air continuum, and water-vapour calculation",
        "Dry-air pressure p and water-vapour partial pressure e describe one atmospheric state",
        "Additional minor molecular species identified by P.676-13 are not included",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}

/** ITU-R P.676-13 Annex 1 equation (10), for a uniform near-ground terrestrial path. */
export function calculateTerrestrialGaseousAttenuation(
  input: TerrestrialGaseousAttenuationInput,
): CalculationResult<TerrestrialGaseousAttenuationValue> {
  const validation = new ValidationCollector();
  validation.greaterThan("pathLengthKilometers", input.pathLengthKilometers, 0);
  validation.throwIfAny();
  const components = calculateComponents(input);
  const specific = specificValue(components);

  return calculationResult(
    {
      ...specific,
      pathLengthKilometers: input.pathLengthKilometers,
      dryAirPathAttenuationDb:
        specific.dryAirSpecificAttenuationDbPerKilometer * input.pathLengthKilometers,
      waterVapourPathAttenuationDb:
        specific.waterVapourSpecificAttenuationDbPerKilometer * input.pathLengthKilometers,
      totalPathAttenuationDb:
        specific.totalSpecificAttenuationDbPerKilometer * input.pathLengthKilometers,
    },
    {
      id: "itu-r-p676-13-terrestrial-gaseous-attenuation",
      version: "P.676-13:2022-08/annex-1/equations-1-10",
      assumptions: [
        "Terrestrial or slightly inclined path close to the ground",
        "Temperature, dry-air pressure, and water-vapour state are uniform along the path",
        "No vertical atmospheric profile or refracted slant-path integration is performed",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}
