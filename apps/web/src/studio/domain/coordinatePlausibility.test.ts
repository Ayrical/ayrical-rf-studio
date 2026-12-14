import { describe, expect, it } from "vitest";
import {
  evaluateCoordinatePlausibility,
  isOnLand,
  type PlausibilitySite,
} from "./coordinatePlausibility";

const denver: PlausibilitySite = {
  code: "DEN-01",
  name: "Denver Yard",
  longitude: -104.99,
  latitude: 39.74,
};

function warningCodes(longitude: number, latitude: number, sites: PlausibilitySite[] = [denver]) {
  return evaluateCoordinatePlausibility({ longitude, latitude, sites }).warnings.map((w) => w.code);
}

describe("coordinate plausibility", () => {
  it("classifies land and open water against the bundled Natural Earth polygons", () => {
    expect(isOnLand(-104.99, 39.74)).toBe(true); // Denver, inland North America
    expect(isOnLand(-140, 5)).toBe(false); // mid Pacific
  });

  it("flags the 0,0 null-island default that means coordinates were never set", () => {
    expect(warningCodes(0, 0)).toContain("null-island");
  });

  it("flags an open-water point — the classic transposed-sign symptom", () => {
    expect(warningCodes(-140, 5)).toContain("open-ocean");
  });

  it("flags a point implausibly far from every planned site", () => {
    // London is real land, but ~4,700 mi from a Denver project — a likely sign error.
    const codes = warningCodes(-0.1, 51.5);
    expect(codes).toContain("far-from-project");
    expect(codes).not.toContain("open-ocean");
  });

  it("passes a nearby inland point and reports oriented distance to the nearest site", () => {
    const result = evaluateCoordinatePlausibility({
      longitude: -104.9,
      latitude: 39.8,
      sites: [denver],
    });
    expect(result.level).toBe("ok");
    expect(result.warnings).toHaveLength(0);
    expect(result.context).toContain("of DEN-01");
    expect(result.context).toMatch(/mi/);
  });

  it("uses a name instead of an id-like value when the nearest site has no code", () => {
    const result = evaluateCoordinatePlausibility({
      longitude: -104.9,
      latitude: 39.8,
      sites: [{ name: "Test Tower 1", longitude: -104.99, latitude: 39.74 }],
    });

    expect(result.context).toContain("of Test Tower 1");
  });

  it("reports coordinate context and distance warnings in the selected unit system", () => {
    const nearby = evaluateCoordinatePlausibility(
      { longitude: -104.9, latitude: 39.8, sites: [denver] },
      "metric",
    );
    expect(nearby.context).toMatch(/≈ \d+(?:\.\d)? km .* of DEN-01/);
    expect(nearby.context).not.toMatch(/mi/);

    const distant = evaluateCoordinatePlausibility(
      { longitude: -0.1, latitude: 51.5, sites: [denver] },
      "metric",
    );
    expect(distant.warnings.find(({ code }) => code === "far-from-project")?.message).toMatch(
      /≈ \d+ km from the nearest planned site/,
    );
  });
});
