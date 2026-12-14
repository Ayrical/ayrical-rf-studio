import { describe, expect, it } from "vitest";
import {
  buildLinkEngineeringAudits,
  buildLinkEngineeringResults,
  type LinkEngineeringContext,
} from "./engineeringResults";

const provenance = [
  {
    sourceId: "survey:fixture",
    sourceType: "measurement" as const,
    name: "Engineering result fixture",
  },
];

const context: LinkEngineeringContext = {
  frequencyGigahertz: 11,
  pathLengthKilometers: 30,
  terrain: {
    transmitterAntennaAltitudeMetersAmsl: 300,
    receiverAntennaAltitudeMetersAmsl: 500,
    meanTerrainElevationMetersAmsl: 200,
    significantObstruction: {
      distanceFromTransmitterKilometers: 10,
      distanceToReceiverKilometers: 20,
      pathClearanceMeters: -5,
    },
    provenance,
  },
};

describe("desktop engineering result presentation", () => {
  it("lists every absent engineering fact instead of using display assumptions", () => {
    const results = buildLinkEngineeringResults({
      frequencyGigahertz: 11,
      pathLengthKilometers: 30,
    });
    const multipath = results.find(({ id }) => id === "multipath");
    const clutter = results.find(({ id }) => id === "clutter");
    expect(multipath).toMatchObject({
      status: "missing-input",
      primaryValue: "Not calculated",
      requiredInputs: expect.arrayContaining([
        expect.objectContaining({ field: "terrainEvidence" }),
        expect.objectContaining({ field: "geoclimaticFactorWorstMonthPercent" }),
        expect.objectContaining({ field: "refractivityIncreaseDnd75NUnits" }),
      ]),
    });
    expect(clutter).toMatchObject({
      status: "missing-input",
      requiredInputs: expect.arrayContaining([
        expect.objectContaining({ field: "environment" }),
        expect.objectContaining({ field: "underlyingModelClutterAccounting" }),
      ]),
    });
  });

  it("presents calculated values only when every model input is explicit", () => {
    const results = buildLinkEngineeringResults(context, {
      multipath: {
        fadeDepthDb: 40,
        meanTerrainExcludesTrees: true,
        geoclimaticFactorWorstMonthPercent: 0.0001,
        refractivityIncreaseDnd75NUnits: 20,
        pathClearanceCondition: "grazing-or-better-at-k-1.33",
      },
      diffraction: {
        terrainModel: "average",
        clutterTreatment: "included-in-obstruction-clearance",
      },
      clutter: {
        percentageLocations: 50,
        clutteredTerminalCount: 2,
        environment: "urban-or-suburban",
        terminalHeightCondition: "well-below-clutter",
        underlyingModelClutterAccounting: "not-accounted",
        provenance,
      },
    });
    expect(results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "multipath", status: "calculated" }),
        expect.objectContaining({ id: "diffraction", status: "calculated" }),
        expect.objectContaining({ id: "clutter", status: "calculated" }),
      ]),
    );
    expect(results.every(({ requiredInputs }) => requiredInputs.length === 0)).toBe(true);
    expect(results.every(({ assumptions }) => assumptions.length > 0)).toBe(true);
    expect(results.every(({ provenance: sources }) => sources.length > 0)).toBe(true);
    expect(results.find(({ id }) => id === "clutter")?.provenance).toEqual(provenance);
  });

  it("shows unsupported outcomes such as clutter double counting", () => {
    const clutter = buildLinkEngineeringResults(context, {
      clutter: {
        percentageLocations: 50,
        clutteredTerminalCount: 2,
        environment: "urban-or-suburban",
        terminalHeightCondition: "well-below-clutter",
        underlyingModelClutterAccounting: "already-accounted",
      },
    }).find(({ id }) => id === "clutter");
    expect(clutter).toMatchObject({
      status: "unsupported",
      primaryValue: "Not calculated",
      explanation: expect.stringContaining("must not be added"),
    });
  });

  it("turns the displayed executions into exact complete and blocked audit attempts", () => {
    const explicitInputs = {
      multipath: {
        fadeDepthDb: 40,
        meanTerrainExcludesTrees: true,
        geoclimaticFactorWorstMonthPercent: 0.0001,
        refractivityIncreaseDnd75NUnits: 20,
        pathClearanceCondition: "grazing-or-better-at-k-1.33" as const,
      },
    };
    const results = buildLinkEngineeringResults(context, explicitInputs);
    const audits = buildLinkEngineeringAudits(context, explicitInputs, results);

    expect(audits.find(({ model }) => model.id === "itu-r-p530-multipath")).toMatchObject({
      model: { version: "P.530-19", implementation: "@ayrical-rf/rf-core@0.1.0" },
      inputs: {
        fadeDepthDb: 40,
        transmitterAntennaAltitudeMetersAmsl: 300,
        meanTerrainElevationMetersAmsl: 200,
      },
      attempt: {
        status: "complete",
        outputs: { fadeExceedanceWorstMonthPercent: expect.any(Number) },
      },
    });
    expect(
      audits.find(({ model }) => model.id === "terrestrial-statistical-clutter"),
    ).toMatchObject({
      attempt: {
        status: "blocked",
        missingInputs: expect.arrayContaining([
          expect.objectContaining({ path: "inputs.percentageLocations" }),
        ]),
      },
    });
  });
});
