import { describe, expect, it } from "vitest";
import {
  EARTH_MEAN_RADIUS_METERS,
  FCC_ASR_STRONG_MATCH_METERS,
  matchFccAsrRecords,
  normalizeFccAsrRecord,
  selectedFccSiteFields,
} from "../src/index.js";

const transform = (latitude: number, longitude: number) => ({
  latitude,
  longitude,
  method: "NADCON5 fixture transform v1",
});

describe("explicit FCC ASR enrichment policy", () => {
  const origin = normalizeFccAsrRecord(
    {
      asrNumber: "1234567",
      latitude: 39,
      longitude: -105,
      horizontalDatum: "NAD83",
      supportStructureHeightM: 300,
      groundElevationM: 1800,
      sourceRevision: "FCC complete registration 2026-07-19",
    },
    ({ latitude, longitude }) => transform(latitude, longitude),
  );

  it("classifies geodesic matches at, inside, and outside the named threshold", () => {
    const latitudeDegreesPerMeter = 180 / Math.PI / EARTH_MEAN_RADIUS_METERS;
    for (const [meters, strong] of [
      [24.9, true],
      [FCC_ASR_STRONG_MATCH_METERS, true],
      [25.1, false],
    ] as const) {
      const record = { ...origin, latitude: origin.latitude + meters * latitudeDegreesPerMeter };
      expect(matchFccAsrRecords(origin, [record])[0]?.strong).toBe(strong);
    }
  });

  it("requires datum-transform evidence before matching", () => {
    expect(() =>
      normalizeFccAsrRecord(
        {
          asrNumber: "1234567",
          latitude: 39,
          longitude: -105,
          horizontalDatum: "NAD83",
          sourceRevision: "fixture",
        },
        ({ latitude, longitude }) => ({ latitude, longitude, method: "" }),
      ),
    ).toThrow(/transform/u);
  });

  it("populates only physical support fields after explicit selection", () => {
    expect(selectedFccSiteFields(origin)).toMatchObject({
      name: "FCC ASR 1234567",
      structureHeightM: 300,
      groundElevationM: 1800,
    });
    expect(selectedFccSiteFields(origin)).not.toHaveProperty("antennaHeightM");
  });
});
