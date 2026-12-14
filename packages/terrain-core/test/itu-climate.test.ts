import { describe, expect, it } from "vitest";
import { type ItuClimateLookupInput, lookupItuClimate } from "../src/itu-climate.js";
import { climateFixture } from "./fixtures/itu-grid-fixture.js";

const source = (content: string, file_name = "LogK.csv") => ({
  file_name,
  encoding: "utf8" as const,
  content,
  retrieved_at: "2026-09-04T00:00:00.000Z",
});
const base: ItuClimateLookupInput = {
  dataset: "p530-19-logk",
  latitude: 89.6875,
  longitude: -179.625,
  source: source(climateFixture("logk", { "1:1": "-2", "1:2": "-4", "2:1": "-6", "2:2": "-8" })),
};

describe("official-format ITU climate grids", () => {
  it("bilinearly interpolates LogK before exponentiating, retaining the four weighted inputs", () => {
    // dx=1/2, dy=1/4: weights 3/8,3/8,1/8,1/8; logK=-4, K%=0.0001.
    const result = lookupItuClimate(base);
    expect(result.lookup.value).toBe(-4);
    expect(result.lookup.corners.map((c) => c.weight)).toEqual([0.375, 0.375, 0.125, 0.125]);
    expect(result.model_inputs.geoclimatic_factor_worst_month_percent).toBeCloseTo(0.0001, 12);
    expect(result.lookup.source_verification).toBe("unverified-user-supplied-file");
    expect(JSON.parse(result.input_provenance[0]?.notes ?? "{}").corners).toEqual(
      result.lookup.corners,
    );
  });
  it("respects R001's south-to-north row ordering and does not mislabel older recommendation files", () => {
    const result = lookupItuClimate({
      dataset: "p837-8-r001",
      latitude: -89.84375,
      longitude: -179.8125,
      source: source(
        climateFixture("rain", { "1:1": "10", "1:2": "20", "2:1": "30", "2:2": "40" }),
        "R001.TXT",
      ),
    });
    expect(result.lookup.value).toBe(20);
    expect(result.model_inputs.rain_rate_exceeded_001_mm_h).toBe(20);
    expect(result.lookup.corners[0]?.latitude).toBe(-89.875);
    expect(() => lookupItuClimate({ ...base, dataset: "p837-7-r001" as never })).toThrow(
      /Unsupported/,
    );
  });
  it("preserves signed P453 gradient and provides no ITM or dN75 substitution", () => {
    const result = lookupItuClimate({
      dataset: "p453-14-dn1km-50",
      latitude: 0,
      longitude: -90,
      source: source(climateFixture("dn50"), "DN_50d00_v1.txt"),
    });
    expect(result.lookup.normalized_longitude).toBe(270);
    expect(result.lookup.value).toBe(-40);
    expect(result.lookup.unit).toBe("N-units/km");
    expect(result.model_inputs).toEqual({});
  });
  it("maps P530 dN75 in N-units without treating it as a gradient", () => {
    const result = lookupItuClimate({
      ...base,
      dataset: "p530-19-dn75",
      source: source(climateFixture("dn75"), "dN75.csv"),
    });
    expect(result.model_inputs.refractivity_increase_dnd75_n_units).toBe(20);
    expect(result.lookup.unit).toBe("N-units");
  });
  it("does not clamp tiny negative dN75 source values into calculator inputs", () => {
    const result = lookupItuClimate({
      ...base,
      dataset: "p530-19-dn75",
      latitude: 89.75,
      longitude: -179.75,
      source: source(climateFixture("dn75", { "1:1": "-0.000002" }), "dN75.csv"),
    });
    expect(result.lookup.value).toBe(-0.000002);
    expect(result.model_inputs).toEqual({});
    expect(result.warnings.join(" ")).toMatch(/without clamping/);
  });
  it("uses the same meridian for both dateline spellings and permits both poles", () => {
    const a = lookupItuClimate({ ...base, longitude: -180, latitude: 90 });
    const b = lookupItuClimate({ ...base, longitude: 180, latitude: 90 });
    expect(a.lookup.value).toBe(b.lookup.value);
    expect(a.lookup.value).toBe(-4);
    expect(lookupItuClimate({ ...base, latitude: -90 }).lookup.value).toBe(-4);
  });
  it("blocks contributing voids but does not let a zero-weight neighboring void spoil an exact point", () => {
    const data = source(climateFixture("logk", { "1:2": "NaN" }));
    const missing = lookupItuClimate({ ...base, source: data });
    expect(missing.status).toBe("missing-data");
    expect(missing.lookup.value).toBeNull();
    expect(missing.model_inputs).toEqual({});
    const exact = lookupItuClimate({ ...base, source: data, latitude: 89.75, longitude: -179.75 });
    expect(exact.lookup.value).toBe(-4);
    const sentinel = lookupItuClimate({
      ...base,
      source: { ...source(climateFixture("logk", { "1:2": "-9999" })), no_data_value: -9999 },
    });
    expect(sentinel.status).toBe("missing-data");
  });
  it("rejects malformed rows, wrong filename/checksum and invalid coordinates", () => {
    expect(() => lookupItuClimate({ ...base, source: source("1,2\n3,4") })).toThrow(/rows/);
    const seam = lookupItuClimate({
      ...base,
      source: source(climateFixture("logk", { "1:0": "-5" })),
    });
    expect(seam.lookup.longitude_seam).toMatchObject({
      differing_rows: 1,
      maximum_numeric_difference: 1,
    });
    expect(seam.warnings.join(" ")).toMatch(/seam/);
    expect(() =>
      lookupItuClimate({ ...base, source: source(base.source.content, "dN75.csv") }),
    ).toThrow(/Expected/);
    expect(() =>
      lookupItuClimate({ ...base, source: { ...base.source, sha256: "0".repeat(64) } }),
    ).toThrow(/checksum/);
    expect(() => lookupItuClimate({ ...base, latitude: 91 })).toThrow();
  });
});
