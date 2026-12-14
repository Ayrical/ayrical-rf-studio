import { describe, expect, it } from "vitest";
import {
  calculateGaseousSpecificAttenuation,
  calculateTerrestrialGaseousAttenuation,
  ITU_R_P676_13,
  RfValidationError,
} from "../src/index.js";

const standardAtmosphere = {
  temperatureKelvin: 288.15,
  dryAirPressureHectopascals: 1013.25,
  waterVapourDensityGramsPerCubicMeter: 7.5,
} as const;

// ITU Study Group 3 validation workbook CG-3M3J-13-ValEx-Rev8.3.0,
// sheet "P.676-13 SpAtt", equations (1)-(9), standard-atmosphere rows.
const officialVectors = [
  {
    frequencyGigahertz: 12,
    dryDbPerKm: 0.00869826406877357,
    wetDbPerKm: 0.00953538822024593,
  },
  {
    frequencyGigahertz: 20,
    dryDbPerKm: 0.0118835504778076,
    wetDbPerKm: 0.0970473048151117,
  },
  {
    frequencyGigahertz: 60,
    dryDbPerKm: 14.6234747964861,
    wetDbPerKm: 0.154841840636247,
  },
  {
    frequencyGigahertz: 90,
    dryDbPerKm: 0.0388697110724235,
    wetDbPerKm: 0.341973394422181,
  },
  {
    frequencyGigahertz: 130,
    dryDbPerKm: 0.0415090835995228,
    wetDbPerKm: 0.751844703646129,
  },
] as const;

describe("calculateGaseousSpecificAttenuation", () => {
  it.each(
    officialVectors,
  )("matches the official P.676-13 validation vector at $frequencyGigahertz GHz", ({
    frequencyGigahertz,
    dryDbPerKm,
    wetDbPerKm,
  }) => {
    const result = calculateGaseousSpecificAttenuation({
      frequencyGigahertz,
      ...standardAtmosphere,
    });

    expect(result.value.dryAirSpecificAttenuationDbPerKilometer).toBeCloseTo(dryDbPerKm, 11);
    expect(result.value.waterVapourSpecificAttenuationDbPerKilometer).toBeCloseTo(wetDbPerKm, 11);
    expect(result.value.totalSpecificAttenuationDbPerKilometer).toBeCloseTo(
      dryDbPerKm + wetDbPerKm,
      11,
    );
  });

  it("produces the same result from equivalent vapour density and partial pressure", () => {
    const fromDensity = calculateGaseousSpecificAttenuation({
      frequencyGigahertz: 23,
      ...standardAtmosphere,
    });
    const fromPressure = calculateGaseousSpecificAttenuation({
      frequencyGigahertz: 23,
      temperatureKelvin: standardAtmosphere.temperatureKelvin,
      dryAirPressureHectopascals: standardAtmosphere.dryAirPressureHectopascals,
      waterVapourPartialPressureHectopascals:
        (standardAtmosphere.waterVapourDensityGramsPerCubicMeter *
          standardAtmosphere.temperatureKelvin) /
        216.7,
    });

    expect(fromPressure.value.totalSpecificAttenuationDbPerKilometer).toBeCloseTo(
      fromDensity.value.totalSpecificAttenuationDbPerKilometer,
      14,
    );
    expect(fromPressure.value.inputs.suppliedWaterVapourInput).toBe("partial-pressure");
    expect(fromDensity.value.inputs.suppliedWaterVapourInput).toBe("density");
  });

  it("retains standards identity, normalized inputs, and input provenance", () => {
    const source = {
      sourceId: "weather-1",
      sourceType: "measurement" as const,
      name: "Path weather station",
      version: "2026-07-14T12:00Z",
    };
    const result = calculateGaseousSpecificAttenuation({
      frequencyGigahertz: 18,
      ...standardAtmosphere,
      provenance: [source, source],
    });

    expect(result.value.recommendation).toEqual(ITU_R_P676_13);
    expect(result.calculation.version).toContain("P.676-13");
    expect(result.value.inputs.waterVapourPartialPressureHectopascals).toBeCloseTo(
      9.97288878634056,
      12,
    );
    expect(result.provenance).toEqual([source]);
    expect(result.warnings).toEqual([]);
  });

  it("supports the recommendation frequency endpoints and a vacuum boundary", () => {
    for (const frequencyGigahertz of [1, 1_000]) {
      const result = calculateGaseousSpecificAttenuation({
        frequencyGigahertz,
        temperatureKelvin: 288.15,
        dryAirPressureHectopascals: 0,
        waterVapourDensityGramsPerCubicMeter: 0,
      });
      expect(result.value.totalSpecificAttenuationDbPerKilometer).toBe(0);
    }
  });

  it.each([
    { ...standardAtmosphere, frequencyGigahertz: 0.999 },
    { ...standardAtmosphere, frequencyGigahertz: 1_000.001 },
    { ...standardAtmosphere, frequencyGigahertz: 10, temperatureKelvin: 0 },
    {
      ...standardAtmosphere,
      frequencyGigahertz: 10,
      dryAirPressureHectopascals: -1,
    },
  ])("rejects values outside the defined physical/model range %#", (input) => {
    expect(() => calculateGaseousSpecificAttenuation(input)).toThrow(RfValidationError);
  });

  it("requires exactly one water-vapour representation", () => {
    expect(() =>
      calculateGaseousSpecificAttenuation({
        frequencyGigahertz: 10,
        temperatureKelvin: 288.15,
        dryAirPressureHectopascals: 1013.25,
      }),
    ).toThrow(RfValidationError);
    expect(() =>
      calculateGaseousSpecificAttenuation({
        frequencyGigahertz: 10,
        temperatureKelvin: 288.15,
        dryAirPressureHectopascals: 1013.25,
        waterVapourDensityGramsPerCubicMeter: 7.5,
        waterVapourPartialPressureHectopascals: 9.97,
      }),
    ).toThrow(RfValidationError);
  });

  it("never returns a non-finite value for numerically unresolvable atmospheric input", () => {
    expect(() =>
      calculateGaseousSpecificAttenuation({
        frequencyGigahertz: 60,
        temperatureKelvin: Number.MIN_VALUE,
        dryAirPressureHectopascals: 1013.25,
        waterVapourDensityGramsPerCubicMeter: 7.5,
      }),
    ).toThrow(RfValidationError);
  });
});

describe("calculateTerrestrialGaseousAttenuation", () => {
  it("applies P.676-13 equation (10) to a uniform terrestrial path", () => {
    const result = calculateTerrestrialGaseousAttenuation({
      frequencyGigahertz: 60,
      pathLengthKilometers: 2.5,
      ...standardAtmosphere,
    });

    expect(result.value.totalPathAttenuationDb).toBeCloseTo(
      result.value.totalSpecificAttenuationDbPerKilometer * 2.5,
      13,
    );
    expect(result.calculation.assumptions).toContain(
      "Temperature, dry-air pressure, and water-vapour state are uniform along the path",
    );
  });

  it("rejects a zero-length path", () => {
    expect(() =>
      calculateTerrestrialGaseousAttenuation({
        frequencyGigahertz: 12,
        pathLengthKilometers: 0,
        ...standardAtmosphere,
      }),
    ).toThrow(RfValidationError);
  });
});
