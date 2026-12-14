import { describe, expect, it } from "vitest";
import {
  evaluatePropagationOutage,
  type PropagationOutageInput,
} from "../src/propagation-outage.js";
import reference from "./fixtures/p530-current-reference.json";
import parameters from "./fixtures/propagation-outage.json";

const input = {
  ...parameters,
  provenance: [
    {
      sourceId: "test-fixture",
      sourceType: "manual",
      name: "Synthetic workflow fixture; not a real link or measured modem",
    },
  ],
} as PropagationOutageInput;
describe("bounded single-hop propagation chain", () => {
  it("keeps the annual rain basis, converts clear air, and distinguishes a planning sum from service availability", () => {
    const evaluation = evaluatePropagationOutage(input);
    expect(evaluation.status).toBe("calculated");
    if (evaluation.status !== "calculated") return;
    const value = evaluation.result.value;
    expect(value.serviceAvailability).toBeNull();
    expect(value.referenceBer).toBe(0.001);
    expect(value.components.multipath.value.multipathOccurrenceFactorWorstMonthPercent).toBeCloseTo(
      57.33058458515214,
      10,
    );
    expect(value.components.selective.value.meanDelayNanoseconds).toBeCloseTo(
      Number(reference.meanDelay40Km),
      10,
    );
    expect(value.clearAir.averageAnnualProbability).toBeLessThan(
      value.clearAir.averageWorstMonthProbability,
    );
    expect(value.annualPropagationPlanningEstimate.probabilityBounds.lower).toBeCloseTo(
      value.clearAir.averageAnnualProbability + value.rain.averageAnnualProbabilityBounds.lower,
      14,
    );
    expect(value.annualUnionEventProbabilityBounds.lower).toBe(
      Math.max(
        value.clearAir.averageAnnualProbability,
        value.rain.averageAnnualProbabilityBounds.lower,
      ),
    );
    expect(value.components.timeConversion.calculation.version).toContain("P.841-5");
    expect(evaluation.result.provenance).toEqual(input.provenance);
  });
  it.each([
    "parametersAtReferenceBer",
    "budgetIncludesStaticLosses",
    "selectiveSignature",
    "crossPolarization",
    "diversity",
    "provenance",
  ] as const)("blocks absent %s rather than silently treating its effects as zero", (field) => {
    const changed = { ...input };
    delete changed[field];
    const result = evaluatePropagationOutage(changed);
    expect(result.status).toBe("missing-input");
    if (result.status !== "calculated") expect(result.missingInputs).toContain(field);
  });
  it("blocks unsourced rainfall or unsupported melting-layer and clearance facts", () => {
    for (const changed of [
      { ...input, rain: { ...input.rain, pathBelowMeltingLayer: false } },
      { ...input, rain: { ...input.rain, rainRateExceeded001MillimetersPerHour: undefined } },
      { ...input, multipath: { ...input.multipath, pathClearanceCondition: "unknown" } },
    ]) {
      expect(evaluatePropagationOutage(changed as PropagationOutageInput).status).not.toBe(
        "calculated",
      );
    }
  });
  it("retains a probability bound when fade margin exceeds the verified rain tail", () => {
    const result = evaluatePropagationOutage({ ...input, fadeMarginDb: 100 });
    expect(result.status).toBe("calculated");
    if (result.status !== "calculated") return;
    expect(result.result.value.components.rainOutage.status).toBe("bounded");
    expect(result.result.value.annualPropagationPlanningEstimate.probability).toBeNull();
    expect(result.result.value.rain.averageAnnualProbabilityBounds).toEqual({
      lower: 0,
      upper: 1e-5,
    });
  });
  it("requires explicit cochannel applicability and constrains diversity to its measured range", () => {
    const crossPolarization = {
      kind: "cochannel-horizontal-vertical" as const,
      guaranteedBoresightXpdDb: 40,
      carrierToInterferenceAtBerDb: 20,
      xpicImprovementDb: 0,
      u0Db: 15,
      transmitAntennas: { kind: "single" as const },
    };
    expect(evaluatePropagationOutage({ ...input, crossPolarization }).status).toBe("missing-input");
    expect(() =>
      evaluatePropagationOutage({
        ...input,
        diversity: {
          kind: "vertical-space-maximum-power",
          verticalSeparationMeters: 10,
          netGainDifferenceDb: 1,
          overlandPath: true,
        },
      }),
    ).toThrow(/43/);
    const valid = evaluatePropagationOutage({
      ...input,
      pathLengthKilometers: 60,
      crossPolarization: { ...crossPolarization, smallElevationAngleApplicable: true },
      diversity: {
        kind: "vertical-space-maximum-power",
        verticalSeparationMeters: 10,
        netGainDifferenceDb: 1,
        overlandPath: true,
      },
    });
    expect(valid.status).toBe("calculated");
    if (valid.status !== "calculated") return;
    expect(valid.result.value.components.diversity).not.toBeNull();
    expect(
      valid.result.value.components.rainXpd?.warnings.some((w) => w.code === "MISSING_PROVENANCE"),
    ).toBe(false);
    expect(valid.result.value.components.timeConversion.provenance).toEqual(input.provenance);
    expect(valid.result.value.components.clearAirXpd).not.toBeNull();
    expect(valid.result.value.components.rainXpd).not.toBeNull();
    expect(
      valid.result.value.components.circularRainAttenuationForXpd?.value.inputs
        .polarizationTiltAngleDegrees,
    ).toBe(45);
    expect(valid.result.value.components.rainXpd?.value.inputs.attenuation001Db).toBe(
      valid.result.value.components.circularRainAttenuationForXpd?.value.attenuationExceeded001Db,
    );
    expect(valid.result.value.components.rainXpd?.value.inputs.attenuation001Db).not.toBe(
      valid.result.value.components.rainAttenuation.value.attenuationExceeded001Db,
    );
  });
});

it("rejects impossible BER thresholds and blocks missing diversity applicability", () => {
  for (const referenceBer of [0, 1, Number.NaN])
    expect(() => evaluatePropagationOutage({ ...input, referenceBer })).toThrow(/referenceBer/);
  const result = evaluatePropagationOutage({
    ...input,
    pathLengthKilometers: 60,
    diversity: {
      kind: "vertical-space-maximum-power",
      verticalSeparationMeters: 10,
      netGainDifferenceDb: 1,
    },
  });
  expect(result.status).toBe("missing-input");
  if (result.status !== "calculated")
    expect(result.missingInputs).toContain("diversity.overlandPath");
});

it("reproduces the published ITU table 8 clear-air total through the composed current chain", () => {
  // WP3M 2012 table 8 row 3: Pns=9.652e-5, Ps=6.664e-4,
  // PXP=7.5717e-6, Pt=7.705e-4. The occurrence factor is the published
  // input; current K is solved independently for synthetic 300/500/200 m
  // geometry, not represented as a real grid lookup or old-edition K.
  const result = evaluatePropagationOutage({
    ...input,
    frequencyGigahertz: 8,
    pathLengthKilometers: 45,
    multipath: {
      ...input.multipath,
      geoclimaticFactorWorstMonthPercent: 0.000013017213039088402,
    },
    crossPolarization: {
      kind: "cochannel-horizontal-vertical",
      guaranteedBoresightXpdDb: 42,
      carrierToInterferenceAtBerDb: 25,
      xpicImprovementDb: 20,
      u0Db: 15,
      smallElevationAngleApplicable: true,
      transmitAntennas: { kind: "dual", verticalSeparationMeters: 2 },
    },
  });
  expect(result.status).toBe("calculated");
  if (result.status !== "calculated") return;
  expect(
    result.result.value.components.multipath.value.multipathOccurrenceFactorWorstMonthPercent,
  ).toBeCloseTo(9.652, 10);
  expect(result.result.value.clearAir.averageWorstMonthProbability).toBeCloseTo(0.0007705, 7);
});
