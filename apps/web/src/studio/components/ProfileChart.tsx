import type { TerrainProfileAnalysisValue } from "@ayrical-rf/rf-core";
import type { TerrainProfilePackage } from "@ayrical-rf/terrain-core";
import { CircleAlert, Maximize2, Mountain } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  buildProfileChartModel,
  type ChartViewport,
  formatSampleReadout,
  nearestSampleByPixel,
  type ProfileChartModel,
} from "../domain/profileChartModel";
import { formatDistance, formatLength, type UnitSystem } from "../domain/units";
import { EmptyState } from "./EmptyState";
import { ModalDialog } from "./ModalDialog";

interface ProfileChartProps {
  terrain: TerrainProfilePackage | undefined;
  analysis: TerrainProfileAnalysisValue | undefined;
  /** The link geodesic distance — used only for the pre-terrain empty-state copy. */
  distanceMeters: number;
  unitSystem: UnitSystem;
  /** True when the recorded calculation for this link is stale (item 04 surface, preserved). */
  stale: boolean;
  /** Model assumptions shown beside the expanded chart. */
  assumptions?: readonly string[] | undefined;
}

const INLINE_PADDING: Omit<ChartViewport, "width" | "height"> = {
  padTop: 12,
  padRight: 14,
  padBottom: 24,
  padLeft: 48,
};
const EXPANDED_PADDING: Omit<ChartViewport, "width" | "height"> = {
  padTop: 20,
  padRight: 24,
  padBottom: 36,
  padLeft: 64,
};
const FALLBACK_INLINE = { width: 680, height: 150 };
const FALLBACK_EXPANDED = { width: 900, height: 420 };

/**
 * Measures an element, falling back to fixed dimensions where ResizeObserver is absent
 * (jsdom). The returned ref MUST go on a box the chart does not size — see
 * `.profile-chart__plot`, which holds the out-of-flow SVG (#183): an `<svg>` with a
 * viewBox and no definite height derives its height from that viewBox, so measuring any
 * box the SVG contributes to feeds the measurement back into itself and the chart grows
 * on every observation until it is clipped out of its tray.
 */
function useMeasuredSize(fallback: { width: number; height: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(fallback);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    // A zero-size reading means the box is not laid out yet (collapsed tray, hidden tab);
    // keep the fallback and wait for the observer rather than drawing into nothing.
    const measure = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setSize((current) =>
        current.width === width && current.height === height ? current : { width, height },
      );
    };
    // Measure up front: the observer's first callback only lands after the first paint,
    // so without this the chart paints once at the fallback size and jumps.
    measure(node.clientWidth, node.clientHeight);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      measure(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

function verdictStatus(verdict: "clear" | "fresnel-infringed" | "obstructed"): string {
  return verdict === "obstructed" ? "danger" : verdict === "fresnel-infringed" ? "warn" : "ok";
}

/** The analysed chart: terrain, LOS chord, Fresnel envelope, critical point, and a cursor. */
function AnalyzedChart({
  analysis,
  unitSystem,
  padding,
  fallback,
  stale,
}: {
  analysis: TerrainProfileAnalysisValue;
  unitSystem: UnitSystem;
  padding: Omit<ChartViewport, "width" | "height">;
  fallback: { width: number; height: number };
  stale: boolean;
}) {
  const { ref, size } = useMeasuredSize(fallback);
  const model: ProfileChartModel = useMemo(
    () => buildProfileChartModel(analysis, { ...size, ...padding }, unitSystem),
    [analysis, padding, size, unitSystem],
  );
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Keep the cursor in range if the model changes underneath it (unit switch, resize).
  useEffect(() => {
    setCursorIndex((current) =>
      current === null ? null : Math.min(current, model.samples.length - 1),
    );
  }, [model.samples.length]);

  const cursorSample = cursorIndex === null ? undefined : model.samples[cursorIndex];
  const readout = cursorSample ? formatSampleReadout(cursorSample, unitSystem) : undefined;

  const handlePointer = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const ratio = rect.width === 0 ? 0 : (event.clientX - rect.left) / rect.width;
      const nearest = nearestSampleByPixel(model, ratio * model.viewport.width);
      if (nearest) setCursorIndex(nearest.index);
    },
    [model],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (model.samples.length === 0) return;
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        setCursorIndex((current) => {
          const start = current ?? model.criticalPoint?.index ?? 0;
          const delta = event.key === "ArrowRight" ? 1 : -1;
          return Math.max(0, Math.min(model.samples.length - 1, start + delta));
        });
      } else if (event.key === "Home") {
        event.preventDefault();
        setCursorIndex(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setCursorIndex(model.samples.length - 1);
      } else if (event.key === "Escape" && cursorIndex !== null) {
        event.preventDefault();
        setCursorIndex(null);
      }
    },
    [cursorIndex, model],
  );

  const critical = model.criticalPoint;
  const criticalStatus = critical ? verdictStatus(critical.verdict) : undefined;
  const summary = `Path profile ${formatDistance(model.pathDistanceMeters, unitSystem)}; ${
    analysis.lineOfSightClear ? "line of sight clear" : "terrain intersects line of sight"
  }; minimum clearance ${
    analysis.minimumLineOfSightClearanceMeters === null
      ? "not available"
      : formatLength(analysis.minimumLineOfSightClearanceMeters, unitSystem)
  }.`;

  return (
    // The chart is a WAI-ARIA slider: a keyboard-steppable sample cursor over the profile.
    <div
      className={`profile-chart profile-chart--analyzed ${stale ? "is-stale" : ""}`}
      role="slider"
      tabIndex={0}
      aria-label="Terrain path profile with line-of-sight and Fresnel clearance"
      aria-valuemin={0}
      aria-valuemax={model.samples.length - 1}
      aria-valuenow={cursorIndex ?? undefined}
      aria-valuetext={readout?.announcement ?? summary}
      onKeyDown={handleKeyDown}
      onBlur={() => setCursorIndex(null)}
    >
      {stale ? (
        <span className="profile-chart__badge" data-status="stale">
          Stale — recorded inputs changed
        </span>
      ) : null}
      {/* The measured plot box: it sizes the SVG, never the other way round (#183). */}
      <div className="profile-chart__plot" ref={ref}>
        <svg
          ref={svgRef}
          className="profile-chart__svg"
          viewBox={`0 0 ${model.viewport.width} ${model.viewport.height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={summary}
          onPointerMove={handlePointer}
          onPointerLeave={() => setCursorIndex(null)}
        >
          <title>{summary}</title>
          <defs>
            <pattern
              id="profile-missing-hatch"
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1="0" y1="0" x2="0" y2="6" className="profile-chart__hatch-line" />
            </pattern>
          </defs>
          {/* Horizontal elevation gridlines + labels */}
          {model.yTicks.map((tick) => (
            <g key={`y-${tick.value}`}>
              <line
                className="profile-chart__grid"
                x1={model.viewport.padLeft}
                y1={tick.position}
                x2={model.viewport.width - model.viewport.padRight}
                y2={tick.position}
              />
              <text
                className="profile-chart__axis-label"
                x={model.viewport.padLeft - 6}
                y={tick.position}
                textAnchor="end"
                dominantBaseline="middle"
              >
                {tick.label}
              </text>
            </g>
          ))}
          {/* Vertical distance ticks + labels */}
          {model.xTicks.map((tick) => (
            <g key={`x-${tick.value}`}>
              <line
                className="profile-chart__grid profile-chart__grid--x"
                x1={tick.position}
                y1={model.viewport.padTop}
                x2={tick.position}
                y2={model.viewport.height - model.viewport.padBottom}
              />
              <text
                className="profile-chart__axis-label"
                x={tick.position}
                y={model.viewport.height - model.viewport.padBottom + 14}
                textAnchor="middle"
              >
                {tick.label}
              </text>
            </g>
          ))}
          {/* First-Fresnel (60%) clearance envelope */}
          <path className="profile-chart__fresnel" d={model.fresnelEnvelopePath} />
          {/* Line-of-sight chord */}
          <line
            className="profile-chart__los"
            x1={model.lineOfSight.x1}
            y1={model.lineOfSight.y1}
            x2={model.lineOfSight.x2}
            y2={model.lineOfSight.y2}
          />
          {/* Effective terrain surface (ground + Earth bulge) */}
          <path className="profile-chart__terrain-fill" d={model.terrainAreaPath} />
          <path className="profile-chart__terrain-line" d={model.terrainLinePath} />
          {/* Critical clearance point */}
          {critical ? (
            <g className="profile-chart__critical" data-status={criticalStatus}>
              <path
                className="profile-chart__critical-marker"
                d={`M${critical.xPixels} ${critical.yPixels - 6} L${critical.xPixels + 6} ${critical.yPixels} L${critical.xPixels} ${critical.yPixels + 6} L${critical.xPixels - 6} ${critical.yPixels} Z`}
              />
            </g>
          ) : null}
          {/* Hover / keyboard cursor */}
          {cursorSample ? (
            <g className="profile-chart__cursor">
              <line
                x1={cursorSample.xPixels}
                y1={model.viewport.padTop}
                x2={cursorSample.xPixels}
                y2={model.viewport.height - model.viewport.padBottom}
              />
              <circle
                cx={cursorSample.xPixels}
                cy={cursorSample.terrainYPixels}
                r={3}
                className="profile-chart__cursor-dot"
              />
            </g>
          ) : null}
        </svg>
      </div>
      {critical ? (
        // The critical point is the sample with the least first-Fresnel clearance ratio —
        // the RF-limiting location — so its clearance is labelled as such, not as the
        // global minimum LOS clearance (which the results panel reports separately).
        <p className="profile-chart__callout" data-status={criticalStatus}>
          Critical clearance{" "}
          <strong className="numeric">
            {critical.clearanceMeters >= 0 ? "+" : "−"}
            {formatLength(Math.abs(critical.clearanceMeters), unitSystem)}
          </strong>{" "}
          at <span className="numeric">{formatDistance(critical.distanceMeters, unitSystem)}</span>
          {critical.fresnelClearanceRatio === null
            ? null
            : ` · ${Math.round(critical.fresnelClearanceRatio * 100)}% first Fresnel`}
        </p>
      ) : null}
      <output className="profile-chart__readout" aria-live="polite">
        {readout ? (
          <>
            <span>
              <span className="profile-chart__readout-key">Distance</span>
              <span className="numeric">{readout.distance}</span>
            </span>
            <span>
              <span className="profile-chart__readout-key">Terrain</span>
              <span className="numeric">{readout.elevation}</span>
            </span>
            <span>
              <span className="profile-chart__readout-key">Clearance</span>
              <span className="numeric">{readout.clearance}</span>
            </span>
            <span>
              <span className="profile-chart__readout-key">Fresnel</span>
              <span className="numeric">{readout.fresnel}</span>
            </span>
          </>
        ) : (
          <span className="profile-chart__readout-hint">
            Hover or focus the chart, then use ← → to inspect each sample.
          </span>
        )}
      </output>
    </div>
  );
}

/** Terrain-only fallback: a real polyline with hatched gaps where samples are missing. */
function TerrainOnlyChart({
  terrain,
  padding,
  fallback,
  note,
}: {
  terrain: TerrainProfilePackage;
  padding: Omit<ChartViewport, "width" | "height">;
  fallback: { width: number; height: number };
  note: string;
}) {
  const { ref, size } = useMeasuredSize(fallback);
  const geometry = useMemo(() => {
    const samples = terrain.profile.samples;
    const elevations = samples.flatMap((sample) =>
      sample.elevationMeters === null ? [] : [sample.elevationMeters],
    );
    const minimum = Math.min(...elevations);
    const maximum = Math.max(...elevations);
    const span = Math.max(1, maximum - minimum);
    const plotLeft = padding.padLeft;
    const plotRight = size.width - padding.padRight;
    const plotTop = padding.padTop;
    const plotBottom = size.height - padding.padBottom;
    const width = Math.max(1, plotRight - plotLeft);
    const height = Math.max(1, plotBottom - plotTop);
    const total = terrain.profile.pathDistanceMeters;
    const toX = (distance: number) => plotLeft + (total <= 0 ? 0 : (distance / total) * width);
    const toY = (elevation: number) =>
      plotTop + ((maximum - elevation) / span) * height * 0.86 + height * 0.07;

    // Split the polyline into contiguous runs, recording missing spans for hatching.
    const runs: { x: number; y: number }[][] = [];
    const gaps: { x1: number; x2: number }[] = [];
    let run: { x: number; y: number }[] = [];
    let lastPresentX: number | null = null;
    for (const sample of samples) {
      const x = toX(sample.distanceMeters);
      if (sample.elevationMeters === null) {
        if (run.length > 0) runs.push(run);
        run = [];
        continue;
      }
      if (lastPresentX !== null && x - lastPresentX > width / Math.max(1, samples.length - 1) + 1) {
        gaps.push({ x1: lastPresentX, x2: x });
      }
      run.push({ x, y: toY(sample.elevationMeters) });
      lastPresentX = x;
    }
    if (run.length > 0) runs.push(run);

    return { runs, gaps, plotBottom, plotTop, minimum, maximum };
  }, [padding, size, terrain]);

  return (
    <div className="profile-chart profile-chart--terrain-only">
      <div className="profile-chart__plot" ref={ref}>
        <svg
          className="profile-chart__svg"
          viewBox={`0 0 ${size.width} ${size.height}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Terrain elevation profile; ${note}`}
        >
          <defs>
            <pattern
              id="profile-only-hatch"
              width="6"
              height="6"
              patternUnits="userSpaceOnUse"
              patternTransform="rotate(45)"
            >
              <line x1="0" y1="0" x2="0" y2="6" className="profile-chart__hatch-line" />
            </pattern>
          </defs>
          {geometry.gaps.map((gap) => (
            <rect
              key={`gap-${gap.x1}`}
              x={gap.x1}
              y={geometry.plotTop}
              width={Math.max(0, gap.x2 - gap.x1)}
              height={geometry.plotBottom - geometry.plotTop}
              fill="url(#profile-only-hatch)"
              className="profile-chart__gap"
            />
          ))}
          {geometry.runs.map((run) => (
            <polyline
              key={`run-${run[0]?.x ?? 0}-${run.at(-1)?.x ?? 0}`}
              className="profile-chart__terrain-line"
              points={run.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(" ")}
            />
          ))}
        </svg>
      </div>
      <p className="profile-chart__note">{note}</p>
    </div>
  );
}

/**
 * Terrain path-profile chart (item 19). Renders one of: no-terrain, incomplete-coverage,
 * terrain-only, or a fully analysed profile with the LOS chord, first-Fresnel envelope,
 * critical clearance point, and an interactive readout. Also hosts the expanded view.
 */
export function ProfileChart({
  terrain,
  analysis,
  distanceMeters,
  unitSystem,
  stale,
  assumptions,
}: ProfileChartProps) {
  const [expanded, setExpanded] = useState(false);

  if (!terrain) {
    return (
      <EmptyState
        size="panel"
        className="profile-chart"
        icon={<Mountain size={24} />}
        title="Terrain profile not calculated"
        body={`Import or acquire elevation data for this ${formatDistance(distanceMeters, unitSystem)} path.`}
      />
    );
  }

  const validSampleCount = terrain.profile.samples.reduce(
    (count, sample) => count + (sample.elevationMeters === null ? 0 : 1),
    0,
  );
  if (validSampleCount < 2) {
    return (
      <EmptyState
        size="panel"
        className="profile-chart"
        icon={<CircleAlert size={24} />}
        title="Terrain coverage is incomplete"
        body={`${terrain.profile.diagnostics.missingSampleCount} missing samples block analysis.`}
        role="alert"
      />
    );
  }

  const missingCount = terrain.profile.diagnostics.missingSampleCount;
  const chartBody = analysis ? (
    <AnalyzedChart
      analysis={analysis}
      unitSystem={unitSystem}
      padding={INLINE_PADDING}
      fallback={FALLBACK_INLINE}
      stale={stale}
    />
  ) : (
    <TerrainOnlyChart
      terrain={terrain}
      padding={INLINE_PADDING}
      fallback={FALLBACK_INLINE}
      note={
        missingCount > 0
          ? `Incomplete coverage — ${missingCount} missing sample${missingCount === 1 ? "" : "s"}; overlays need a complete profile.`
          : "Antenna heights required to overlay line-of-sight and Fresnel clearance."
      }
    />
  );

  return (
    <div className="profile-chart-shell">
      {chartBody}
      <button
        type="button"
        className="icon-button profile-chart__expand"
        onClick={() => setExpanded(true)}
        aria-label="Expand terrain profile"
      >
        <Maximize2 size={14} aria-hidden="true" />
      </button>
      <ModalDialog
        open={expanded}
        title="Terrain path profile"
        description={
          analysis
            ? `${formatDistance(analysis.pathDistanceMeters, unitSystem)} path · ${
                analysis.lineOfSightClear
                  ? "line of sight clear"
                  : "terrain intersects line of sight"
              }`
            : "Terrain coverage is incomplete for line-of-sight analysis."
        }
        onDismiss={() => setExpanded(false)}
        className="profile-expanded"
      >
        <div className="profile-expanded__body">
          <div className="profile-expanded__chart">
            {analysis ? (
              <AnalyzedChart
                analysis={analysis}
                unitSystem={unitSystem}
                padding={EXPANDED_PADDING}
                fallback={FALLBACK_EXPANDED}
                stale={stale}
              />
            ) : (
              <TerrainOnlyChart
                terrain={terrain}
                padding={EXPANDED_PADDING}
                fallback={FALLBACK_EXPANDED}
                note={
                  missingCount > 0
                    ? `Incomplete coverage — ${missingCount} missing samples.`
                    : "Antenna heights required for line-of-sight and Fresnel overlays."
                }
              />
            )}
          </div>
          {assumptions && assumptions.length > 0 ? (
            <aside className="profile-expanded__assumptions">
              <strong>Model assumptions</strong>
              <ul>
                {assumptions.map((assumption) => (
                  <li key={assumption}>{assumption}</li>
                ))}
              </ul>
            </aside>
          ) : null}
        </div>
      </ModalDialog>
    </div>
  );
}
