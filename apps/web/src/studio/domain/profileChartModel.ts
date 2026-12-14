/**
 * Terrain profile chart geometry (item 19) — the pure, DOM-free layer that turns a
 * real {@link TerrainProfileAnalysisValue} (computed by `@ayrical-rf/rf-core`, never here)
 * into SVG-space coordinates for the path-profile chart: the terrain surface, the
 * straight line-of-sight chord, the first-Fresnel-zone envelope, and the critical
 * clearance point.
 *
 * PHYSICS PROVENANCE: every clearance, Fresnel radius, and LOS elevation is read
 * verbatim from the analysed points the domain produced. This module only *positions*
 * those numbers; it never recomputes propagation. The one derived quantity is the
 * envelope half-height at each sample, which is `firstFresnelRadiusMeters ×
 * requiredClearanceRatio` — the same product the domain uses for
 * `requiredFresnelClearanceMeters`, so the drawn envelope is exactly the clearance
 * boundary the verdict is measured against.
 *
 * EARTH CURVATURE: the domain adds the effective-Earth bulge to the obstruction
 * elevation and keeps the line of sight straight (`effectiveObstructionElevationMetersAmsl`
 * = ground + obstruction + bulge). We plot that effective surface so the vertical gap
 * between terrain and the straight LOS chord IS the reported clearance — the standard
 * "k-factor flattened" path-profile convention. Endpoints carry zero bulge, so the
 * plotted endpoint elevations still equal true ground.
 */

import type { AnalyzedTerrainPoint, TerrainProfileAnalysisValue } from "@ayrical-rf/rf-core";
import {
  formatDistance,
  formatLength,
  metersToFeet,
  metersToMiles,
  type UnitSystem,
} from "./units";

/** The planning clearance fraction the domain defaults to (60% of the first Fresnel zone). */
export const DEFAULT_REQUIRED_FRESNEL_CLEARANCE_RATIO = 0.6;

export interface ChartViewport {
  readonly width: number;
  readonly height: number;
  readonly padTop: number;
  readonly padRight: number;
  readonly padBottom: number;
  readonly padLeft: number;
}

export interface ChartTick {
  readonly value: number;
  readonly position: number;
  readonly label: string;
}

/** A per-sample readout row — the source for hover and keyboard cursor announcements. */
export interface ChartSample {
  readonly index: number;
  readonly distanceMeters: number;
  readonly xPixels: number;
  /** Effective terrain surface (ground + obstruction + Earth bulge), AMSL. */
  readonly terrainElevationMeters: number;
  readonly terrainYPixels: number;
  readonly lineOfSightElevationMeters: number;
  readonly lineOfSightYPixels: number;
  readonly lineOfSightClearanceMeters: number;
  readonly firstFresnelRadiusMeters: number;
  /** Domain-computed required clearance (radius × the ratio the analysis ran with). */
  readonly requiredFresnelClearanceMeters: number;
  /** LOS clearance expressed in first-Fresnel radii; null at the endpoints (zero radius). */
  readonly fresnelClearanceRatio: number | null;
}

export type ClearanceVerdict = "clear" | "fresnel-infringed" | "obstructed";

export interface CriticalPointMarker {
  readonly index: number;
  readonly distanceMeters: number;
  readonly xPixels: number;
  readonly yPixels: number;
  readonly clearanceMeters: number;
  readonly fresnelClearanceRatio: number | null;
  readonly verdict: ClearanceVerdict;
}

export interface ProfileChartModel {
  readonly viewport: ChartViewport;
  readonly pathDistanceMeters: number;
  readonly minElevationMeters: number;
  readonly maxElevationMeters: number;
  /** Filled terrain polygon (effective surface down to the plot floor). */
  readonly terrainAreaPath: string;
  /** Terrain surface polyline. */
  readonly terrainLinePath: string;
  /** Straight line-of-sight chord between the two antenna phase centres. */
  readonly lineOfSight: {
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
  };
  /** Closed polygon of the required-clearance first-Fresnel envelope (upper + lower boundary). */
  readonly fresnelEnvelopePath: string;
  readonly criticalPoint: CriticalPointMarker | undefined;
  readonly xTicks: readonly ChartTick[];
  readonly yTicks: readonly ChartTick[];
  readonly samples: readonly ChartSample[];
  readonly requiredClearanceRatio: number;
}

function niceStep(rawStep: number): number {
  if (rawStep <= 0 || !Number.isFinite(rawStep)) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const stepFactor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return stepFactor * magnitude;
}

/** Tick values on a "nice" step spanning [min, max], inclusive of covered round numbers. */
function niceTicks(min: number, max: number, targetCount: number): number[] {
  if (!(max > min)) return [min];
  const step = niceStep((max - min) / Math.max(1, targetCount));
  const first = Math.ceil(min / step) * step;
  const ticks: number[] = [];
  for (let value = first; value <= max + step * 1e-6; value += step) {
    // Guard against binary-fraction drift accumulating across the loop.
    ticks.push(Math.round(value / step) * step);
  }
  return ticks;
}

function distanceTickLabel(meters: number, system: UnitSystem): string {
  const value = system === "imperial" ? metersToMiles(meters) : meters / 1_000;
  const unit = system === "imperial" ? "mi" : "km";
  const decimals = value !== 0 && Math.abs(value) < 1 ? 1 : Math.abs(value) < 10 ? 1 : 0;
  return `${value.toFixed(decimals)} ${unit}`;
}

function elevationTickLabel(meters: number, system: UnitSystem): string {
  const value = system === "imperial" ? metersToFeet(meters) : meters;
  const unit = system === "imperial" ? "ft" : "m";
  return `${Math.round(value).toLocaleString()} ${unit}`;
}

function classifyVerdict(
  clearanceMeters: number,
  fresnelRatio: number | null,
  requiredRatio: number,
): ClearanceVerdict {
  if (clearanceMeters < 0) return "obstructed";
  if (fresnelRatio !== null && fresnelRatio < requiredRatio) return "fresnel-infringed";
  return "clear";
}

/**
 * Builds the chart geometry for an analysed path. The required-clearance ratio should
 * match the ratio the analysis was run with (the domain default is 0.6); it only scales
 * the drawn envelope, never the underlying clearance figures.
 */
export function buildProfileChartModel(
  analysis: TerrainProfileAnalysisValue,
  viewport: ChartViewport,
  unitSystem: UnitSystem,
  requiredClearanceRatio: number = DEFAULT_REQUIRED_FRESNEL_CLEARANCE_RATIO,
): ProfileChartModel {
  const points = analysis.points;
  const pathDistanceMeters = analysis.pathDistanceMeters;
  const plotLeft = viewport.padLeft;
  const plotRight = viewport.width - viewport.padRight;
  const plotTop = viewport.padTop;
  const plotBottom = viewport.height - viewport.padBottom;
  const plotWidth = Math.max(1, plotRight - plotLeft);
  const plotHeight = Math.max(1, plotBottom - plotTop);

  // Vertical domain spans everything drawn so nothing clips: terrain, the LOS chord, and
  // both Fresnel envelope boundaries. The envelope half-height is the domain's own
  // `requiredFresnelClearanceMeters` (radius × the ratio the analysis actually ran with),
  // not a UI-recomputed 60% — so the drawn envelope always equals the clearance boundary
  // the verdict is measured against, even if the analysis ran at a non-default ratio.
  let minElevation = Number.POSITIVE_INFINITY;
  let maxElevation = Number.NEGATIVE_INFINITY;
  const consider = (value: number) => {
    if (value < minElevation) minElevation = value;
    if (value > maxElevation) maxElevation = value;
  };
  for (const point of points) {
    const envelopeHalf = point.requiredFresnelClearanceMeters;
    consider(point.effectiveObstructionElevationMetersAmsl);
    consider(point.lineOfSightElevationMetersAmsl + envelopeHalf);
    consider(point.lineOfSightElevationMetersAmsl - envelopeHalf);
  }
  if (!Number.isFinite(minElevation) || !Number.isFinite(maxElevation)) {
    minElevation = 0;
    maxElevation = 1;
  }
  const rawSpan = maxElevation - minElevation;
  const pad = rawSpan > 0 ? rawSpan * 0.08 : 1;
  const domainMin = minElevation - pad;
  const domainMax = maxElevation + pad;
  const domainSpan = Math.max(1e-9, domainMax - domainMin);

  const toX = (distanceMeters: number): number =>
    plotLeft + (pathDistanceMeters <= 0 ? 0 : (distanceMeters / pathDistanceMeters) * plotWidth);
  const toY = (elevationMeters: number): number =>
    plotTop + ((domainMax - elevationMeters) / domainSpan) * plotHeight;

  const samples: ChartSample[] = points.map((point: AnalyzedTerrainPoint, index) => ({
    index,
    distanceMeters: point.distanceFromTransmitterMeters,
    xPixels: toX(point.distanceFromTransmitterMeters),
    terrainElevationMeters: point.effectiveObstructionElevationMetersAmsl,
    terrainYPixels: toY(point.effectiveObstructionElevationMetersAmsl),
    lineOfSightElevationMeters: point.lineOfSightElevationMetersAmsl,
    lineOfSightYPixels: toY(point.lineOfSightElevationMetersAmsl),
    lineOfSightClearanceMeters: point.lineOfSightClearanceMeters,
    firstFresnelRadiusMeters: point.firstFresnelRadiusMeters,
    requiredFresnelClearanceMeters: point.requiredFresnelClearanceMeters,
    fresnelClearanceRatio: point.fresnelClearanceRatio,
  }));

  const terrainLinePath = samples
    .map(
      (sample, index) =>
        `${index === 0 ? "M" : "L"}${sample.xPixels.toFixed(2)} ${sample.terrainYPixels.toFixed(2)}`,
    )
    .join(" ");
  const terrainAreaPath =
    samples.length === 0
      ? ""
      : `M${plotLeft.toFixed(2)} ${plotBottom.toFixed(2)} ` +
        samples
          .map((sample) => `L${sample.xPixels.toFixed(2)} ${sample.terrainYPixels.toFixed(2)}`)
          .join(" ") +
        ` L${plotRight.toFixed(2)} ${plotBottom.toFixed(2)} Z`;

  const upperBoundary = samples.map((sample) => ({
    x: sample.xPixels,
    y: toY(sample.lineOfSightElevationMeters + sample.requiredFresnelClearanceMeters),
  }));
  const lowerBoundary = samples.map((sample) => ({
    x: sample.xPixels,
    y: toY(sample.lineOfSightElevationMeters - sample.requiredFresnelClearanceMeters),
  }));
  const fresnelEnvelopePath =
    samples.length === 0
      ? ""
      : upperBoundary
          .map(
            (point, index) =>
              `${index === 0 ? "M" : "L"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`,
          )
          .join(" ") +
        " " +
        [...lowerBoundary]
          .reverse()
          .map((point) => `L${point.x.toFixed(2)} ${point.y.toFixed(2)}`)
          .join(" ") +
        " Z";

  const first = samples[0];
  const last = samples.at(-1);
  const lineOfSight = {
    x1: first ? first.xPixels : plotLeft,
    y1: toY(analysis.transmitterElevationMetersAmsl),
    x2: last ? last.xPixels : plotRight,
    y2: toY(analysis.receiverElevationMetersAmsl),
  };

  let criticalPoint: CriticalPointMarker | undefined;
  if (analysis.criticalPointIndex !== null) {
    const index = analysis.criticalPointIndex;
    const point = points[index];
    const sample = samples[index];
    if (point && sample) {
      criticalPoint = {
        index,
        distanceMeters: point.distanceFromTransmitterMeters,
        xPixels: sample.xPixels,
        yPixels: sample.terrainYPixels,
        clearanceMeters: point.lineOfSightClearanceMeters,
        fresnelClearanceRatio: point.fresnelClearanceRatio,
        // Derive the required ratio from the domain itself (required / radius) so the
        // verdict tracks the ratio the analysis ran with, not a UI assumption.
        verdict: classifyVerdict(
          point.lineOfSightClearanceMeters,
          point.fresnelClearanceRatio,
          point.firstFresnelRadiusMeters > 0
            ? point.requiredFresnelClearanceMeters / point.firstFresnelRadiusMeters
            : requiredClearanceRatio,
        ),
      };
    }
  }

  const xTicks: ChartTick[] = niceTicks(0, pathDistanceMeters, 5)
    .filter((value) => value >= 0 && value <= pathDistanceMeters + 1e-6)
    .map((value) => ({
      value,
      position: toX(value),
      label: distanceTickLabel(value, unitSystem),
    }));
  const yTicks: ChartTick[] = niceTicks(domainMin, domainMax, 4)
    .filter((value) => value >= domainMin - 1e-6 && value <= domainMax + 1e-6)
    .map((value) => ({
      value,
      position: toY(value),
      label: elevationTickLabel(value, unitSystem),
    }));

  return {
    viewport,
    pathDistanceMeters,
    minElevationMeters: domainMin,
    maxElevationMeters: domainMax,
    terrainAreaPath,
    terrainLinePath,
    lineOfSight,
    fresnelEnvelopePath,
    criticalPoint,
    xTicks,
    yTicks,
    samples,
    requiredClearanceRatio,
  };
}

/** The sample nearest a pointer x-position (SVG px), for the hover crosshair. */
export function nearestSampleByPixel(
  model: ProfileChartModel,
  xPixels: number,
): ChartSample | undefined {
  let nearest: ChartSample | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const sample of model.samples) {
    const delta = Math.abs(sample.xPixels - xPixels);
    if (delta < nearestDistance) {
      nearestDistance = delta;
      nearest = sample;
    }
  }
  return nearest;
}

export interface ProfileReadout {
  readonly distance: string;
  readonly elevation: string;
  readonly clearance: string;
  readonly fresnel: string;
  /** Signed, sr-friendly full sentence for the live region. */
  readonly announcement: string;
}

/** Formats one sample into unit-aware readout strings shared by hover and keyboard cursors. */
export function formatSampleReadout(sample: ChartSample, unitSystem: UnitSystem): ProfileReadout {
  const distance = formatDistance(sample.distanceMeters, unitSystem);
  const elevation = formatLength(sample.terrainElevationMeters, unitSystem);
  const signedClearance = `${sample.lineOfSightClearanceMeters >= 0 ? "+" : "−"}${formatLength(
    Math.abs(sample.lineOfSightClearanceMeters),
    unitSystem,
  )}`;
  const fresnel =
    sample.fresnelClearanceRatio === null
      ? "n/a"
      : `${Math.round(sample.fresnelClearanceRatio * 100)}%`;
  return {
    distance,
    elevation,
    clearance: signedClearance,
    fresnel,
    announcement: `${distance}: terrain ${elevation}, line-of-sight clearance ${signedClearance}, Fresnel ${fresnel}`,
  };
}
