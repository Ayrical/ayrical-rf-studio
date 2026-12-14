import { evaluateAverageTerrainDiffractionLoss } from "./clutter-diffraction.js";
import { calculateGeodesic } from "./geodesy.js";
import { calculateLinkBudget } from "./link-budget.js";
import { calculateFreeSpacePathLoss } from "./propagation.js";
import { calculationResult, missingProvenanceWarning } from "./result.js";
import { analyzeTerrainProfile, type TerrainProfilePoint } from "./terrain.js";
import type { CalculationResult, CalculationWarning, DataProvenance } from "./types.js";
import { ValidationCollector, validateProvenance } from "./validation.js";

export interface TerrainHeightSweepBudget {
  readonly transmitPowerDbm: number;
  readonly transmitterAntennaGainDbi: number;
  readonly receiverAntennaGainDbi: number;
  readonly transmitterCableLossDb?: number;
  readonly receiverCableLossDb?: number;
  readonly receiverSensitivityDbm?: number;
}

export interface TerrainHeightSweepInput {
  readonly frequencyHz: number;
  readonly transmitterHeightOptionsMetersAgl: readonly number[];
  readonly receiverHeightOptionsMetersAgl: readonly number[];
  readonly profile: readonly TerrainProfilePoint[];
  readonly effectiveEarthRadiusFactor?: number;
  readonly requiredFresnelClearanceRatio?: number;
  readonly maximumRecommendedSampleSpacingMeters?: number;
  readonly budget?: TerrainHeightSweepBudget;
  readonly provenance?: readonly DataProvenance[];
}

export interface TerrainHeightSweepPair {
  readonly transmitterHeightMetersAgl: number;
  readonly receiverHeightMetersAgl: number;
  readonly lineOfSightClear: boolean;
  readonly meetsRequiredFresnelClearance: boolean;
  readonly minimumFresnelClearanceRatio: number | null;
  readonly maximumClearanceDeficitMeters: number;
  readonly criticalPointIndex: number | null;
  readonly diffraction: ReturnType<typeof evaluateAverageTerrainDiffractionLoss>;
  readonly receivedPowerDbm: number | null;
  readonly fadeMarginDb: number | null;
  readonly warnings: readonly CalculationWarning[];
}

export interface TerrainHeightSweepValue {
  readonly pathDistanceMeters: number;
  readonly pairs: readonly TerrainHeightSweepPair[];
  readonly recommendation: {
    readonly transmitterHeightMetersAgl: number;
    readonly receiverHeightMetersAgl: number;
  } | null;
}

function validateHeightOptions(
  field: string,
  values: readonly number[],
  validation: ValidationCollector,
) {
  if (values.length < 1 || values.length > 32)
    validation.add({
      field,
      code: "OUT_OF_RANGE",
      message: "must contain 1 to 32 entries",
      value: values.length,
    });
  values.forEach((value, index) => {
    validation.range(`${field}[${index}]`, value, 0, 3_000);
    if (index > 0 && value <= (values[index - 1] as number))
      validation.add({
        field: `${field}[${index}]`,
        code: "NOT_STRICTLY_INCREASING",
        message: "must be greater than the preceding height",
        value,
      });
  });
}

export function sweepTerrainProfileHeights(
  input: TerrainHeightSweepInput,
): CalculationResult<TerrainHeightSweepValue> {
  const validation = new ValidationCollector();
  validateHeightOptions(
    "transmitterHeightOptionsMetersAgl",
    input.transmitterHeightOptionsMetersAgl,
    validation,
  );
  validateHeightOptions(
    "receiverHeightOptionsMetersAgl",
    input.receiverHeightOptionsMetersAgl,
    validation,
  );
  const pairCount =
    input.transmitterHeightOptionsMetersAgl.length * input.receiverHeightOptionsMetersAgl.length;
  if (pairCount > 1_024)
    validation.add({
      field: "heightPairs",
      code: "TOO_MANY",
      message: "must not exceed 1024",
      value: pairCount,
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();

  const pairs: TerrainHeightSweepPair[] = [];
  let pathDistanceMeters = 0;
  for (const transmitterHeightMetersAgl of input.transmitterHeightOptionsMetersAgl) {
    for (const receiverHeightMetersAgl of input.receiverHeightOptionsMetersAgl) {
      const analysis = analyzeTerrainProfile({
        frequencyHz: input.frequencyHz,
        transmitterAntennaHeightMetersAgl: transmitterHeightMetersAgl,
        receiverAntennaHeightMetersAgl: receiverHeightMetersAgl,
        profile: input.profile,
        ...(input.effectiveEarthRadiusFactor === undefined
          ? {}
          : { effectiveEarthRadiusFactor: input.effectiveEarthRadiusFactor }),
        ...(input.requiredFresnelClearanceRatio === undefined
          ? {}
          : { requiredFresnelClearanceRatio: input.requiredFresnelClearanceRatio }),
        ...(input.maximumRecommendedSampleSpacingMeters === undefined
          ? {}
          : { maximumRecommendedSampleSpacingMeters: input.maximumRecommendedSampleSpacingMeters }),
        ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
      });
      pathDistanceMeters = analysis.value.pathDistanceMeters;
      const criticalIndex = analysis.value.criticalPointIndex;
      const criticalPoint =
        criticalIndex === null ? undefined : analysis.value.points[criticalIndex];
      const diffraction = evaluateAverageTerrainDiffractionLoss({
        frequencyGigahertz: input.frequencyHz / 1_000_000_000,
        distanceFromTransmitterKilometers:
          (criticalPoint?.distanceFromTransmitterMeters ?? pathDistanceMeters / 2) / 1_000,
        distanceToReceiverKilometers:
          (pathDistanceMeters -
            (criticalPoint?.distanceFromTransmitterMeters ?? pathDistanceMeters / 2)) /
          1_000,
        pathClearanceAboveObstructionMeters: criticalPoint?.lineOfSightClearanceMeters ?? 0,
        ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
      });
      const warnings = [...analysis.warnings];
      let receivedPowerDbm: number | null = null;
      let fadeMarginDb: number | null = null;
      if (input.budget !== undefined) {
        const fspl = calculateFreeSpacePathLoss({
          distanceMeters: pathDistanceMeters,
          frequencyHz: input.frequencyHz,
          ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
        });
        const diffractionLoss =
          diffraction.status === "calculated"
            ? diffraction.result.value.estimatedDiffractionLossDb
            : 0;
        if (diffraction.status !== "calculated")
          warnings.push({
            code: "DIFFRACTION_LOSS_EXCLUDED",
            severity: "warning",
            message: `Received power uses FSPL only because diffraction was ${diffraction.status}: ${diffraction.message}`,
          });
        const budget = calculateLinkBudget({
          ...input.budget,
          pathLossDb: fspl.value.pathLossDb + diffractionLoss,
          ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
        });
        receivedPowerDbm = budget.value.receivedPowerDbm;
        fadeMarginDb = budget.value.fadeMarginDb;
      }
      pairs.push({
        transmitterHeightMetersAgl,
        receiverHeightMetersAgl,
        lineOfSightClear: analysis.value.lineOfSightClear,
        meetsRequiredFresnelClearance: analysis.value.meetsRequiredFresnelClearance,
        minimumFresnelClearanceRatio: analysis.value.minimumFresnelClearanceRatio,
        maximumClearanceDeficitMeters: analysis.value.maximumClearanceDeficitMeters,
        criticalPointIndex: criticalIndex,
        diffraction,
        receivedPowerDbm,
        fadeMarginDb,
        warnings,
      });
    }
  }
  const recommended = pairs
    .filter((pair) => pair.meetsRequiredFresnelClearance)
    .sort((left, right) => {
      const sum =
        left.transmitterHeightMetersAgl +
        left.receiverHeightMetersAgl -
        right.transmitterHeightMetersAgl -
        right.receiverHeightMetersAgl;
      if (sum !== 0) return sum;
      const maximum =
        Math.max(left.transmitterHeightMetersAgl, left.receiverHeightMetersAgl) -
        Math.max(right.transmitterHeightMetersAgl, right.receiverHeightMetersAgl);
      return maximum || left.transmitterHeightMetersAgl - right.transmitterHeightMetersAgl;
    })[0];
  return calculationResult(
    {
      pathDistanceMeters,
      pairs,
      recommendation: recommended
        ? {
            transmitterHeightMetersAgl: recommended.transmitterHeightMetersAgl,
            receiverHeightMetersAgl: recommended.receiverHeightMetersAgl,
          }
        : null,
    },
    {
      id: "terrain-height-sweep",
      version: "1.0.0",
      assumptions: [
        "Each pair uses the effective-Earth terrain LOS model",
        "P.530 diffraction is reported only when its applicability inputs are available",
        "Received power excludes diffraction when that model is not calculated",
      ],
    },
    input.provenance,
    missingProvenanceWarning(input.provenance),
  );
}

export interface CoverageEndpoint {
  readonly ref: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly antennaHeightMetersAgl?: number;
}
export interface CoverageEvaluationInput {
  readonly frequencyHz: number;
  readonly thresholdDbm: number;
  readonly candidates: readonly CoverageEndpoint[];
  readonly subscribers: readonly CoverageEndpoint[];
  readonly budget: Omit<TerrainHeightSweepBudget, "receiverSensitivityDbm">;
  readonly maxSelectedCandidates?: number;
  readonly includePairs?: boolean;
  readonly provenance?: readonly DataProvenance[];
}
export interface CoverageEvaluationValue {
  readonly pairCount: number;
  readonly coveredSubscriberCount: number;
  readonly totalSubscriberCount: number;
  readonly perCandidate: readonly {
    ref: string;
    coveredCount: number;
    coveredSubscriberRefs?: readonly string[];
  }[];
  readonly perSubscriber: readonly {
    ref: string;
    bestCandidateRef: string | null;
    bestReceivedPowerDbm: number | null;
    covered: boolean;
  }[];
  readonly selection: readonly {
    ref: string;
    marginalNewlyCovered: number;
    cumulativeCovered: number;
  }[];
  readonly pairs?: readonly {
    candidateRef: string;
    subscriberRef: string;
    distanceMeters: number;
    pathLossDb: number;
    receivedPowerDbm: number;
    covered: boolean;
  }[];
}

function validateEndpoints(
  field: string,
  endpoints: readonly CoverageEndpoint[],
  maximum: number,
  validation: ValidationCollector,
) {
  if (endpoints.length < 1 || endpoints.length > maximum)
    validation.add({
      field,
      code: "OUT_OF_RANGE",
      message: `must contain 1 to ${maximum} entries`,
      value: endpoints.length,
    });
  const refs = new Set<string>();
  endpoints.forEach((endpoint, index) => {
    if (!endpoint.ref.trim() || endpoint.ref.length > 128)
      validation.add({
        field: `${field}[${index}].ref`,
        code: "OUT_OF_RANGE",
        message: "must contain 1 to 128 characters",
        value: endpoint.ref,
      });
    if (refs.has(endpoint.ref))
      validation.add({
        field: `${field}[${index}].ref`,
        code: "DUPLICATE",
        message: "must be unique within the list",
        value: endpoint.ref,
      });
    refs.add(endpoint.ref);
    validation.range(`${field}[${index}].latitude`, endpoint.latitude, -90, 90);
    validation.range(`${field}[${index}].longitude`, endpoint.longitude, -180, 180);
    if (endpoint.antennaHeightMetersAgl !== undefined)
      validation.atLeast(
        `${field}[${index}].antennaHeightMetersAgl`,
        endpoint.antennaHeightMetersAgl,
        0,
      );
  });
}

export function evaluateCoverage(
  input: CoverageEvaluationInput,
): CalculationResult<CoverageEvaluationValue> {
  const validation = new ValidationCollector();
  validation.greaterThan("frequencyHz", input.frequencyHz, 0);
  validation.finite("thresholdDbm", input.thresholdDbm);
  validateEndpoints("candidates", input.candidates, 64, validation);
  validateEndpoints("subscribers", input.subscribers, 4_096, validation);
  const pairCount = input.candidates.length * input.subscribers.length;
  if (pairCount > 100_000)
    validation.add({
      field: "pairs",
      code: "TOO_MANY",
      message: "must not exceed 100000",
      value: pairCount,
    });
  if (
    input.maxSelectedCandidates !== undefined &&
    (!Number.isSafeInteger(input.maxSelectedCandidates) ||
      input.maxSelectedCandidates < 1 ||
      input.maxSelectedCandidates > 64)
  )
    validation.add({
      field: "maxSelectedCandidates",
      code: "OUT_OF_RANGE",
      message: "must be an integer between 1 and 64",
      value: input.maxSelectedCandidates,
    });
  validateProvenance(input.provenance, validation);
  validation.throwIfAny();
  const pairs = input.candidates.flatMap((candidate) =>
    input.subscribers.map((subscriber) => {
      const geodesic = calculateGeodesic({
        from: { latitudeDegrees: candidate.latitude, longitudeDegrees: candidate.longitude },
        to: { latitudeDegrees: subscriber.latitude, longitudeDegrees: subscriber.longitude },
        ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
      });
      const distanceMeters = geodesic.value.distanceMeters;
      if (distanceMeters === 0)
        return {
          candidateRef: candidate.ref,
          subscriberRef: subscriber.ref,
          distanceMeters,
          pathLossDb: 0,
          receivedPowerDbm:
            input.budget.transmitPowerDbm -
            (input.budget.transmitterCableLossDb ?? 0) +
            input.budget.transmitterAntennaGainDbi +
            input.budget.receiverAntennaGainDbi -
            (input.budget.receiverCableLossDb ?? 0),
          covered: true,
        };
      const fspl = calculateFreeSpacePathLoss({
        distanceMeters,
        frequencyHz: input.frequencyHz,
        ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
      });
      const budget = calculateLinkBudget({
        ...input.budget,
        pathLossDb: fspl.value.pathLossDb,
        ...(input.provenance === undefined ? {} : { provenance: input.provenance }),
      });
      return {
        candidateRef: candidate.ref,
        subscriberRef: subscriber.ref,
        distanceMeters,
        pathLossDb: fspl.value.pathLossDb,
        receivedPowerDbm: budget.value.receivedPowerDbm,
        covered: budget.value.receivedPowerDbm >= input.thresholdDbm,
      };
    }),
  );
  const coveredBy = new Map(
    input.candidates.map(({ ref }) => [
      ref,
      new Set(
        pairs
          .filter((pair) => pair.candidateRef === ref && pair.covered)
          .map((pair) => pair.subscriberRef),
      ),
    ]),
  );
  const uncovered = new Set(input.subscribers.map(({ ref }) => ref));
  const selection: Array<{ ref: string; marginalNewlyCovered: number; cumulativeCovered: number }> =
    [];
  const selected = new Set<string>();
  while (
    uncovered.size &&
    selection.length < (input.maxSelectedCandidates ?? input.candidates.length)
  ) {
    const choice = [...input.candidates]
      .filter(({ ref }) => !selected.has(ref))
      .map(({ ref }) => ({
        ref,
        newly: [...(coveredBy.get(ref) ?? [])].filter((value) => uncovered.has(value)),
      }))
      .sort((a, b) => b.newly.length - a.newly.length || a.ref.localeCompare(b.ref))[0];
    if (!choice || choice.newly.length === 0) break;
    selected.add(choice.ref);
    for (const ref of choice.newly) uncovered.delete(ref);
    selection.push({
      ref: choice.ref,
      marginalNewlyCovered: choice.newly.length,
      cumulativeCovered: input.subscribers.length - uncovered.size,
    });
  }
  const perCandidate = input.candidates.map(({ ref }) => {
    const refs = [...(coveredBy.get(ref) ?? [])];
    return {
      ref,
      coveredCount: refs.length,
      ...(input.subscribers.length <= 256 ? { coveredSubscriberRefs: refs } : {}),
    };
  });
  const perSubscriber = input.subscribers.map(({ ref }) => {
    const available = pairs
      .filter((pair) => pair.subscriberRef === ref)
      .sort(
        (a, b) =>
          b.receivedPowerDbm - a.receivedPowerDbm || a.candidateRef.localeCompare(b.candidateRef),
      );
    const best = available[0];
    return {
      ref,
      bestCandidateRef: best?.candidateRef ?? null,
      bestReceivedPowerDbm: best?.receivedPowerDbm ?? null,
      covered: best?.covered ?? false,
    };
  });
  const coveredSubscriberCount = perSubscriber.filter(({ covered }) => covered).length;
  const value: CoverageEvaluationValue = {
    pairCount,
    coveredSubscriberCount,
    totalSubscriberCount: input.subscribers.length,
    perCandidate,
    perSubscriber,
    selection,
    ...(input.includePairs === true && pairCount <= 10_000 ? { pairs } : {}),
  };
  return calculationResult(
    value,
    {
      id: "free-space-coverage-screening",
      version: "1.0.0",
      assumptions: [
        "Spherical geodesy, not a WGS 84 ellipsoidal inverse solution",
        "Ideal free-space path loss only",
        "Terrain, clutter, interference, availability, and vendor performance are not evaluated",
        "Antenna heights are declared inputs but are not modeled",
      ],
    },
    input.provenance,
    [
      ...missingProvenanceWarning(input.provenance),
      {
        code: "ANTENNA_HEIGHTS_NOT_MODELED",
        severity: "warning",
        field: "candidates/subscribers.antennaHeightMetersAgl",
        message:
          "Declared antenna heights are retained as inputs but are not evaluated by free-space screening.",
      },
    ],
  );
}
