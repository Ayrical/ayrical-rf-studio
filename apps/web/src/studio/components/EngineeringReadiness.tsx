import type { RfCalculationRecord } from "@ayrical-rf/project-core";
import type { EngineeringResultPresentation } from "../domain/engineeringResults";
import { CALCULATION_FAILED_MESSAGE } from "../domain/rfCalculationCopy";

type EvidenceSource =
  | "Terrain data"
  | "Site survey"
  | "Radio and antenna data"
  | "Climate and planning choices";

const evidenceGuidance: Readonly<Record<string, { source: EvidenceSource; action: string }>> = {
  terrainEvidence: {
    source: "Terrain data",
    action:
      "Load a complete terrain profile and verify antenna elevations in the Path profile tab.",
  },
  meanTerrainExcludesTrees: {
    source: "Terrain data",
    action: "Check whether the terrain data measures bare ground, excluding trees.",
  },
  significantObstruction: {
    source: "Site survey",
    action: "Identify the main obstruction and its position along the path.",
  },
  pathClearanceCondition: {
    source: "Site survey",
    action:
      "Confirm that the signal path clears terrain under the required Earth-curvature assumption.",
  },
  terrainModel: {
    source: "Site survey",
    action: "Have an engineer confirm whether the path fits the supported average-terrain model.",
  },
  clutterTreatment: {
    source: "Site survey",
    action: "Check that obstruction heights include trees and buildings.",
  },
  clutteredTerminalCount: {
    source: "Site survey",
    action: "Identify whether trees or buildings affect one or both endpoints.",
  },
  environment: {
    source: "Site survey",
    action: "Identify whether the affected endpoints are in urban or suburban surroundings.",
  },
  terminalHeightCondition: {
    source: "Site survey",
    action: "Check antenna heights relative to surrounding trees and buildings.",
  },
  fadeDepthDb: {
    source: "Radio and antenna data",
    action: "Supply the fade margin from an approved link budget using the selected equipment.",
  },
  underlyingModelClutterAccounting: {
    source: "Radio and antenna data",
    action:
      "Check whether the link budget already includes loss from trees and buildings, so it is not counted twice.",
  },
  geoclimaticFactorWorstMonthPercent: {
    source: "Climate and planning choices",
    action: "Supply a sourced climate factor for this path.",
  },
  refractivityIncreaseDnd75NUnits: {
    source: "Climate and planning choices",
    action: "Supply sourced atmospheric bending data for this path.",
  },
  percentageLocations: {
    source: "Climate and planning choices",
    action: "Choose the percentage of locations the trees-and-buildings estimate should cover.",
  },
};

const sources: readonly EvidenceSource[] = [
  "Terrain data",
  "Site survey",
  "Radio and antenna data",
  "Climate and planning choices",
];

const modelCopy: Readonly<
  Record<EngineeringResultPresentation["id"], { title: string; explanation: string; limit: string }>
> = {
  multipath: {
    title: "Atmospheric fading",
    explanation:
      "Changes in the atmosphere can bend or weaken a signal even when the path is clear.",
    limit:
      "This estimates one type of fading in the worst month. It does not predict annual service availability.",
  },
  diffraction: {
    title: "Terrain and obstructions",
    explanation: "Terrain and other obstructions can bend and weaken the signal.",
    limit:
      "This is an average-terrain screening estimate. A surveyed path may need a more specific model.",
  },
  clutter: {
    title: "Trees and buildings near antennas",
    explanation: "Surroundings near either endpoint can add signal loss.",
    limit: "This is a statistical estimate across locations, not a measurement of these sites.",
  },
};

interface EngineeringReadinessProps {
  readonly results: readonly EngineeringResultPresentation[];
  readonly savedStatuses: Readonly<
    Partial<Record<EngineeringResultPresentation["id"], RfCalculationRecord["status"]>>
  >;
}

/** Presentation of existing results only: no RF calculations or guessed inputs. */
export function EngineeringReadiness({ results, savedStatuses }: EngineeringReadinessProps) {
  const missingFields = [
    ...new Set(results.flatMap((result) => result.requiredInputs.map(({ field }) => field))),
  ];
  const unknownFields = missingFields.some((field) => !evidenceGuidance[field]);
  return (
    <section className="engineering-readiness" aria-label="Link readiness">
      <h3>What could weaken the signal?</h3>
      <p>
        Each check covers a different effect. Values are previews from current inputs, not proof of
        a successful saved calculation or overall link reliability.
      </p>
      <div className="engineering-results__grid">
        {results.map((result) => {
          const copy = modelCopy[result.id];
          const savedStatus = savedStatuses[result.id];
          const failed = savedStatus === "failed";
          const stale = savedStatus === "stale";
          const incomplete = savedStatus === "blocked" || savedStatus === "partial";
          const status = failed
            ? "Failed"
            : stale
              ? "Needs updating"
              : incomplete
                ? "Saved result incomplete"
                : result.status === "unsupported"
                  ? "Not supported"
                  : result.status === "missing-input"
                    ? "Not calculated"
                    : "Preview available";
          return (
            <article
              className="engineering-readiness__card"
              key={result.id}
              aria-label={copy.title}
            >
              <h4>{copy.title}</h4>
              <strong>{status}</strong>
              <p>{copy.explanation}</p>
              {failed ? (
                <p>
                  Last saved attempt failed. {CALCULATION_FAILED_MESSAGE} The failure details are in
                  Engineering details.
                </p>
              ) : stale ? (
                <p>
                  The saved result belongs to an earlier design. Recalculate and record it for the
                  current link before using it.
                </p>
              ) : incomplete ? (
                <p>
                  The last saved run needs more information. Review its missing evidence in
                  Engineering details, then supply verified inputs and record a new calculation.
                </p>
              ) : result.status === "calculated" ? (
                <>
                  <strong>{result.primaryValue}</strong>
                  <p>{copy.limit}</p>
                </>
              ) : result.status === "unsupported" ? (
                <p>
                  The supplied conditions are outside this model's supported use. Check the reason
                  in Engineering details and ask an RF engineer to select an appropriate method.
                  Adding more inputs alone may not resolve this.
                </p>
              ) : (
                <p>
                  Collect the missing evidence below, then have your agent supply the verified
                  inputs and rerun this check.
                </p>
              )}
            </article>
          );
        })}
      </div>
      {missingFields.length > 0 ? (
        <section aria-label="Missing evidence" className="engineering-readiness__evidence">
          <h3>What information is still needed?</h3>
          <p>
            Shared requirements appear once. An agent can record the evidence; survey findings and
            engineering choices need review.
          </p>
          <div className="engineering-readiness__groups">
            {sources.map((source) => {
              const fields = missingFields.filter(
                (field) => evidenceGuidance[field]?.source === source,
              );
              return fields.length > 0 ? (
                <div key={source}>
                  <h4>{source}</h4>
                  <ul>
                    {fields.map((field) => (
                      <li key={field}>{evidenceGuidance[field]?.action}</li>
                    ))}
                  </ul>
                </div>
              ) : null;
            })}
            {unknownFields ? (
              <p>
                Additional model information is needed. Review the requirements in Engineering
                details with your agent.
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
    </section>
  );
}
