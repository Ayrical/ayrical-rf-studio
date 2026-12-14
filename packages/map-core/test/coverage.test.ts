import { describe, expect, it } from "vitest";
import { queryCoverageGaps, queryManifestCoverageGaps } from "../src/index.js";
import { manifestFixture } from "./support.js";

describe("path coverage gaps", () => {
  it("reports gaps on both sides of partial coverage", () => {
    const gaps = queryCoverageGaps(
      [
        { longitude: -1, latitude: 0 },
        { longitude: 1, latitude: 0 },
      ],
      [{ type: "bbox", west: -0.5, south: -1, east: 0.5, north: 1 }],
      10_000,
    );
    expect(gaps).toHaveLength(2);
    expect(gaps[0]?.start.longitude).toBe(-1);
    expect(gaps[1]?.end.longitude).toBe(1);
    expect(gaps.every(({ edgeUncertaintyMeters }) => edgeUncertaintyMeters === 10_000)).toBe(true);
  });

  it("samples an antimeridian-crossing path along the short direction", () => {
    const gaps = queryCoverageGaps(
      [
        { longitude: 179, latitude: 0 },
        { longitude: -179, latitude: 0 },
      ],
      [{ type: "bbox", west: 178, south: -1, east: -178, north: 1 }],
      5_000,
    );
    expect(gaps).toEqual([]);
  });

  it("filters manifest datasets and rejects unknown IDs", () => {
    const manifest = manifestFixture();
    expect(
      queryManifestCoverageGaps(
        manifest,
        [
          { longitude: -105, latitude: 39.5 },
          { longitude: -105, latitude: 40.5 },
        ],
        { datasetIds: ["usgs-3dep-elevation"] },
      ),
    ).toEqual([]);
    expect(() =>
      queryManifestCoverageGaps(
        manifest,
        [
          { longitude: -105, latitude: 39.5 },
          { longitude: -105, latitude: 40.5 },
        ],
        { datasetIds: ["missing"] },
      ),
    ).toThrow(/does not contain/);
  });

  it("caps pathological path sampling before allocation", () => {
    expect(() =>
      queryCoverageGaps(
        [
          { longitude: -170, latitude: 0 },
          { longitude: 0, latitude: 0 },
        ],
        [],
        1,
      ),
    ).toThrow(/samples/);
  });
});
