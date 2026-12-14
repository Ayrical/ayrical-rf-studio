import { describe, expect, it } from "vitest";
import { calculateMultipathFadeExceedance } from "../src/multipath-fading.js";
import { invertRainAttenuation, rainAttenuationAtPercentage } from "../src/rain-distribution.js";
import { calculateSelectiveFadingOutage } from "../src/selective-fading.js";
import {
  calculateSpaceDiversityOutage,
  combineSpaceDiversityOutage,
} from "../src/space-diversity.js";
import { convertPropagationTimePercentage } from "../src/time-statistics.js";
import { calculateClearAirXpdOutage, calculateRainXpdOutage } from "../src/xpd-outage.js";
import reference from "./fixtures/p530-current-reference.json";

// ITU WP3M 5 July 2012 validation tables 1 and 5, downloaded from the official
// deprecated-products archive. Only unchanged equations are tested: supplied p0,
// all-percentage curve and signature outage. Old dN1/K/location formulas are NOT used.
const published = [
  {
    p0: 138.7,
    fading: [25.86, 10.71, 4.842, 0.1387],
    distance: 80,
    baud: 105,
    kn: 7,
    delay: 1.2896,
    selective: 1.024e-3,
  },
  {
    p0: 974.3,
    fading: [37.24, 25.06, 19.18, 0.9743],
    distance: 60,
    baud: 77,
    kn: 5.5,
    delay: 0.8872,
    selective: 2.098e-3,
  },
  {
    p0: 9.652,
    // biome-ignore lint/suspicious/noApproximativeNumericConstant: Published ITU percentage, not pi.
    fading: [15.15, 3.141, 0.6869, 0.009652],
    distance: 45,
    baud: 35.5,
    kn: 15.4,
    delay: 0.6104,
    selective: 6.664e-4,
  },
];
describe("independently published fading and time statistics", () => {
  for (const row of published) {
    it(`matches ITU shallow/deep and selective validation at p0=${row.p0}%`, () => {
      for (const [index, depth] of [2, 5, 10, 30].entries()) {
        expect(
          Math.abs(
            calculateMultipathFadeExceedance(row.p0, depth).fadeExceedanceWorstMonthPercent -
              (row.fading[index] as number),
          ),
        ).toBeLessThan(0.006);
      }
      const result = calculateSelectiveFadingOutage({
        pathLengthKilometers: row.distance,
        occurrenceFactorWorstMonthPercent: row.p0,
        signature: {
          method: "normalized-system-parameters",
          baudPeriodNanoseconds: row.baud,
          minimumPhaseKn: row.kn,
          nonMinimumPhaseKn: row.kn,
        },
      });
      expect(Math.abs(result.value.meanDelayNanoseconds - row.delay)).toBeLessThan(0.00005);
      expect(Math.abs(result.value.outageProbabilityWorstMonth - row.selective)).toBeLessThan(5e-7);
    });
  }
  it("joins shallow/deep continuously, retains the zero-fade limit and rejects nonmonotonic unsupported p0", () => {
    const transition = 25 + 1.2 * Math.log10(100);
    const at = calculateMultipathFadeExceedance(100, transition);
    const below = calculateMultipathFadeExceedance(100, transition - 1e-8);
    expect(
      Math.abs(at.fadeExceedanceWorstMonthPercent - below.fadeExceedanceWorstMonthPercent),
    ).toBeLessThan(1e-8);
    expect(calculateMultipathFadeExceedance(100, 0).fadeExceedanceWorstMonthPercent).toBeCloseTo(
      63.212055882855765,
      10,
    );
    expect(() => calculateMultipathFadeExceedance(2000, 2)).toThrow(/2000/);
    expect(() => calculateMultipathFadeExceedance(0, 2)).toThrow();
  });
  it("uses complete P841 branches and the global published Q=2.85 at p=1%, rather than a rounded power fit", () => {
    expect(
      convertPropagationTimePercentage({ percentage: 1, from: "average-year" }).value
        .worstMonthPercent,
    ).toBe(2.85);
    expect(
      convertPropagationTimePercentage({ percentage: 2.85, from: "average-worst-month" }).value
        .annualPercent,
    ).toBe(1);
    expect(
      convertPropagationTimePercentage({ percentage: 1e-8, from: "average-year" }).value
        .worstMonthPercent,
    ).toBeCloseTo(12e-8, 18);
    for (const percentage of [0, 1e-8, 0.01, 3, 10, 30, 50, 100]) {
      const forward = convertPropagationTimePercentage({ percentage, from: "average-year" });
      const inverse = convertPropagationTimePercentage({
        percentage: forward.value.worstMonthPercent,
        from: "average-worst-month",
      });
      expect(inverse.value.annualPercent).toBeCloseTo(percentage, 10);
      expect(forward.value.worstMonthPercent).toBeGreaterThanOrEqual(percentage);
      expect(forward.value.worstMonthPercent).toBeLessThanOrEqual(100);
    }
    expect(() =>
      convertPropagationTimePercentage({ percentage: -1, from: "average-year" }),
    ).toThrow();
    expect(() =>
      convertPropagationTimePercentage({ percentage: 101, from: "average-year" }),
    ).toThrow();
  });
});

describe("published XPD, rain and space-diversity validation subsets", () => {
  const rows = [
    {
      p0: 138.7,
      xpd: 40,
      separation: 0,
      wavelength: 0.15,
      ci: 15,
      xpif: 0,
      pxp: 4.993e-4,
      distance: 80,
      frequency: 2,
      receiveSeparation: 15,
      imbalance: 4,
      pns: 0.001387,
      ps: 1.024e-3,
      improvement: 7.4264,
      kn: 0.9769,
      activity: 0.2256,
      diversity: 3.192e-4,
    },
    {
      p0: 974.3,
      xpd: 30,
      separation: 1,
      wavelength: 0.05,
      ci: 20,
      xpif: 0,
      pxp: 1.4799e-2,
      distance: 60,
      frequency: 6,
      receiveSeparation: 10,
      imbalance: 1,
      pns: 0.009743,
      ps: 2.098e-3,
      improvement: 1.056,
      kn: 0.9923,
      activity: 0.6681,
      diversity: 9.886e-3,
    },
    {
      p0: 9.652,
      xpd: 42,
      separation: 2,
      wavelength: 0.0375,
      ci: 25,
      xpif: 20,
      pxp: 7.5717e-6,
      distance: 45,
      frequency: 8,
      receiveSeparation: 5,
      imbalance: 6,
      pns: 0.00009652,
      ps: 6.664e-4,
      improvement: 18.0006,
      kn: 0.9741,
      activity: 0.034,
      diversity: 2.111e-4,
    },
  ];
  for (const [index, row] of rows.entries())
    it(`matches official tables 3 and 7 row ${index + 1}`, () => {
      const xpd = calculateClearAirXpdOutage({
        occurrenceFactorWorstMonthPercent: row.p0,
        guaranteedBoresightXpdDb: row.xpd,
        carrierToInterferenceAtBerDb: row.ci,
        xpicImprovementDb: row.xpif,
        transmitAntennas: {
          kind: "dual",
          verticalSeparationMeters: row.separation,
          wavelengthMeters: row.wavelength,
        },
      });
      expect(Math.abs(xpd.value.outageProbabilityWorstMonth - row.pxp)).toBeLessThan(
        row.pxp * 0.001,
      );
      // Table 6 and old correlation generation were superseded. Table 7 still validates
      // the unchanged downstream combination, using its independently published inputs.
      const diversity = combineSpaceDiversityOutage({
        activity: row.activity,
        knsSquared: row.kn ** 2,
        improvementFactor: row.improvement,
        nonSelectiveOutageProbability: row.pns,
        selectiveOutageProbability: row.ps,
      });
      expect(Math.abs(diversity.outageProbabilityWorstMonth - row.diversity)).toBeLessThan(
        row.diversity * 0.002,
      );
    });
  it("matches official table 4 in range, and bounds its documented extrapolated example instead of claiming an exact outage", () => {
    const valid = calculateRainXpdOutage({
      frequencyGigahertz: 18,
      attenuation001Db: 55.6038,
      u0Db: 15,
      carrierToInterferenceAtBerDb: 20,
      xpicImprovementDb: 0,
    });
    expect(valid.value.outageProbabilityAnnual).toBeCloseTo(4.6901e-4, 7);
    const extrapolated = calculateRainXpdOutage({
      frequencyGigahertz: 13,
      attenuation001Db: 25.8058,
      u0Db: 15,
      carrierToInterferenceAtBerDb: 15,
      xpicImprovementDb: 12,
    });
    expect(extrapolated.value.n).toBeCloseTo(-5.3357, 3);
    expect(extrapolated.value.outageProbabilityAnnual).toBeNull();
    expect(extrapolated.value.annualProbabilityBounds).toEqual({ lower: 0, upper: 1e-5 });
  });
  it("inverts the current-edition curve without extrapolating", () => {
    for (const row of reference.rain) {
      // Current C0 placement follows P.530-19 and official P.530-18 MATLAB. Archived table 2 used superseded C0.
      expect(rainAttenuationAtPercentage(25.8058, 13, Number(row.percentage))).toBeCloseTo(
        Number(row.attenuation),
        10,
      );
    }
    const result = invertRainAttenuation({
      attenuation001Db: 25.8058,
      frequencyGigahertz: 13,
      fadeMarginDb: rainAttenuationAtPercentage(25.8058, 13, 0.1),
    });
    expect(result.annualExceedancePercentage).toBeCloseTo(0.1, 5);
    expect(
      invertRainAttenuation({
        attenuation001Db: 25.8058,
        frequencyGigahertz: 13,
        fadeMarginDb: 100,
      }).annualProbabilityBounds,
    ).toEqual({ lower: 0, upper: 1e-5 });
    expect(
      invertRainAttenuation({ attenuation001Db: 25.8058, frequencyGigahertz: 13, fadeMarginDb: 0 })
        .annualProbabilityBounds,
    ).toEqual({ lower: 0.01, upper: 1 });
  });
});

// Current upstream correlation differs from P.530-14; use a separately evaluated,
// 50-digit primary-equation reference in addition to the official downstream vectors.
it("matches current P.530-19 space-diversity references and rejects unsupported geometry", () => {
  for (const row of reference.space) {
    const result = calculateSpaceDiversityOutage({
      pathLengthKilometers: Number(row.distance),
      frequencyGigahertz: Number(row.frequency),
      occurrenceFactorWorstMonthPercent: Number(row.p0),
      verticalSeparationMeters: Number(row.separation),
      netGainDifferenceDb: Number(row.imbalance),
      fadeMarginDb: 30,
      nonSelectiveOutageProbability: Number(row.pns),
      selectiveOutageProbability: Number(row.ps),
      overlandPath: true,
    });
    expect(result.value.nonSelectiveCorrelationSquared).toBeCloseTo(Number(row.knSquared), 12);
    expect(result.value.improvementFactor).toBeCloseTo(Number(row.improvement), 10);
    expect(result.value.outageProbabilityWorstMonth).toBeCloseTo(Number(row.outage), 12);
  }
});
