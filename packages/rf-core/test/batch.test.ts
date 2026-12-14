import { describe, expect, it } from "vitest";
import { evaluateCoverage, RfValidationError, sweepTerrainProfileHeights } from "../src/index.js";

const profile = [
  { distanceFromTransmitterMeters: 0, groundElevationMetersAmsl: 100 },
  { distanceFromTransmitterMeters: 5_000, groundElevationMetersAmsl: 115 },
  { distanceFromTransmitterMeters: 10_000, groundElevationMetersAmsl: 100 },
];
const coverageBase = {
  frequencyHz: 2.4e9,
  thresholdDbm: -80,
  candidates: [{ ref: "a", latitude: 35, longitude: -97 }],
  subscribers: [{ ref: "s", latitude: 35, longitude: -96.99 }],
  budget: { transmitPowerDbm: 20, transmitterAntennaGainDbi: 10, receiverAntennaGainDbi: 0 },
} as const;

describe("sweepTerrainProfileHeights", () => {
  it("returns tx-major pairs and a deterministic lowest-height recommendation", () => {
    const result = sweepTerrainProfileHeights({
      frequencyHz: 6e9,
      transmitterHeightOptionsMetersAgl: [10, 20],
      receiverHeightOptionsMetersAgl: [10, 20],
      profile: profile.map((point) => ({ ...point, groundElevationMetersAmsl: 100 })),
      requiredFresnelClearanceRatio: 0,
    });
    expect(
      result.value.pairs.map((pair) => [
        pair.transmitterHeightMetersAgl,
        pair.receiverHeightMetersAgl,
      ]),
    ).toEqual([
      [10, 10],
      [10, 20],
      [20, 10],
      [20, 20],
    ]);
    expect(result.value.recommendation).toEqual({
      transmitterHeightMetersAgl: 10,
      receiverHeightMetersAgl: 10,
    });
  });
  it("uses lower max height then lower TX height to break equal-sum ties", () => {
    const flat = profile.map((point) => ({ ...point, groundElevationMetersAmsl: 100 }));
    const result = sweepTerrainProfileHeights({
      frequencyHz: 6e9,
      transmitterHeightOptionsMetersAgl: [10, 15],
      receiverHeightOptionsMetersAgl: [10, 15],
      profile: flat,
      requiredFresnelClearanceRatio: 0.9,
    });
    const qualifying = result.value.pairs
      .filter((pair) => pair.meetsRequiredFresnelClearance)
      .sort(
        (a, b) =>
          a.transmitterHeightMetersAgl +
            a.receiverHeightMetersAgl -
            (b.transmitterHeightMetersAgl + b.receiverHeightMetersAgl) ||
          Math.max(a.transmitterHeightMetersAgl, a.receiverHeightMetersAgl) -
            Math.max(b.transmitterHeightMetersAgl, b.receiverHeightMetersAgl) ||
          a.transmitterHeightMetersAgl - b.transmitterHeightMetersAgl,
      );
    const expected = qualifying[0];
    expect(result.value.recommendation).toEqual(
      expected
        ? {
            transmitterHeightMetersAgl: expected.transmitterHeightMetersAgl,
            receiverHeightMetersAgl: expected.receiverHeightMetersAgl,
          }
        : null,
    );
    expect(
      sweepTerrainProfileHeights({
        frequencyHz: 6e9,
        transmitterHeightOptionsMetersAgl: [10, 15],
        receiverHeightOptionsMetersAgl: [10, 15],
        profile: flat,
        requiredFresnelClearanceRatio: 0.9,
      }).value.recommendation,
    ).toEqual(result.value.recommendation);
  });
  it("preserves ModelNotCalculated and uses FSPL without zero-filling diffraction", () => {
    const result = sweepTerrainProfileHeights({
      frequencyHz: 6e9,
      transmitterHeightOptionsMetersAgl: [20],
      receiverHeightOptionsMetersAgl: [20],
      profile,
      budget: { transmitPowerDbm: 20, transmitterAntennaGainDbi: 10, receiverAntennaGainDbi: 10 },
    });
    const pair = result.value.pairs[0];
    expect(pair?.diffraction.status).toBe("missing-input");
    expect(pair?.receivedPowerDbm).toBeCloseTo(
      40 - 20 * Math.log10((4 * Math.PI * 10_000) / (299_792_458 / 6e9)),
      8,
    );
    expect(pair?.warnings.some(({ code }) => code === "DIFFRACTION_LOSS_EXCLUDED")).toBe(true);
  });
  it.each(
    [[], Array.from({ length: 33 }, (_, i) => i), [1, 1], [0, 3001], [0, Number.NaN]].map(
      (heights) => [heights],
    ),
  )("rejects invalid height lists %#", (heights) => {
    expect(() =>
      sweepTerrainProfileHeights({
        frequencyHz: 6e9,
        transmitterHeightOptionsMetersAgl: heights,
        receiverHeightOptionsMetersAgl: [1],
        profile,
      }),
    ).toThrow(RfValidationError);
  });
  it("enforces the 1024 pair cap", () => {
    expect(() =>
      sweepTerrainProfileHeights({
        frequencyHz: 6e9,
        transmitterHeightOptionsMetersAgl: Array.from({ length: 32 }, (_, i) => i),
        receiverHeightOptionsMetersAgl: Array.from({ length: 33 }, (_, i) => i),
        profile,
      }),
    ).toThrow(/1024/);
  });
});

describe("evaluateCoverage", () => {
  it("matches the hand-computed FSPL budget and pair threshold", () => {
    const value = evaluateCoverage({ ...coverageBase, includePairs: true }).value;
    const pair = value.pairs?.[0];
    expect(pair?.pathLossDb).toBeCloseTo(
      20 * Math.log10((4 * Math.PI * (pair?.distanceMeters as number)) / (299_792_458 / 2.4e9)),
      10,
    );
    expect(pair?.receivedPowerDbm).toBeCloseTo(30 - (pair?.pathLossDb as number), 10);
  });
  it("breaks greedy and best-server ties by ref deterministically", () => {
    const value = evaluateCoverage({
      ...coverageBase,
      candidates: [
        { ref: "z", latitude: 35, longitude: -97 },
        { ref: "a", latitude: 35, longitude: -97 },
      ],
    }).value;
    expect(value.selection[0]?.ref).toBe("a");
    expect(value.perSubscriber[0]?.bestCandidateRef).toBe("a");
  });
  it("enforces endpoint and 100000 pair bounds", () => {
    expect(() => evaluateCoverage({ ...coverageBase, candidates: [] })).toThrow(RfValidationError);
    expect(() =>
      evaluateCoverage({
        ...coverageBase,
        candidates: Array.from({ length: 64 }, (_, i) => ({
          ref: `c${i}`,
          latitude: 0,
          longitude: 0,
        })),
        subscribers: Array.from({ length: 1563 }, (_, i) => ({
          ref: `s${i}`,
          latitude: 1,
          longitude: 1,
        })),
      }),
    ).toThrow(/100000/);
    expect(() =>
      evaluateCoverage({
        ...coverageBase,
        subscribers: Array.from({ length: 4097 }, (_, i) => ({
          ref: `s${i}`,
          latitude: 1,
          longitude: 1,
        })),
      }),
    ).toThrow(RfValidationError);
  });
  it("omits subscriber refs above 256 and caps full pairs at 10000", () => {
    const subscribers = Array.from({ length: 257 }, (_, i) => ({
      ref: `s${i}`,
      latitude: 35,
      longitude: -96.99,
    }));
    const summary = evaluateCoverage({ ...coverageBase, subscribers }).value;
    expect(summary.perCandidate[0]).not.toHaveProperty("coveredSubscriberRefs");
    const candidates = Array.from({ length: 40 }, (_, i) => ({
      ref: `c${i}`,
      latitude: 35,
      longitude: -97,
    }));
    expect(
      evaluateCoverage({ ...coverageBase, candidates, subscribers, includePairs: true }).value,
    ).not.toHaveProperty("pairs");
  });
});
