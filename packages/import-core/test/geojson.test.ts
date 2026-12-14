import { describe, expect, it } from "vitest";
import { inspectGeoJson, previewGeoJson, utf8Source } from "../src/index.js";

function featureCollection(features: readonly unknown[]): string {
  return JSON.stringify({ type: "FeatureCollection", features });
}

describe("GeoJSON inspection", () => {
  it("detects the union of property fields and geometry types", () => {
    const result = inspectGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [-105, 40] },
            properties: { id: "1", name: "North" },
          },
          {
            type: "Feature",
            geometry: {
              type: "LineString",
              coordinates: [
                [-105, 40],
                [-104, 41],
              ],
            },
            properties: { id: "2", status: "planned" },
          },
        ]),
      ),
    );

    expect(result.accepted).toBe(true);
    expect(result.recordCount).toBe(2);
    expect(result.detectedFields).toEqual(["id", "name", "status"]);
    expect(result.geometryTypes).toEqual(["Point", "LineString"]);
    expect(result.parserVersion).toBe("geojson-featurecollection@1.0.0");
  });

  it.each([
    ["malformed JSON", "{", "INVALID_JSON"],
    ["wrong root", JSON.stringify({ type: "Feature", properties: {} }), "INVALID_GEOJSON_ROOT"],
    ["invalid feature", featureCollection([{ type: "NotFeature" }]), "INVALID_FEATURE"],
    [
      "invalid point",
      featureCollection([
        { type: "Feature", geometry: { type: "Point", coordinates: ["x", 40] }, properties: {} },
      ]),
      "INVALID_POINT_COORDINATES",
    ],
  ])("diagnoses %s", (_name, text, code) => {
    const result = inspectGeoJson(utf8Source(text));

    expect(result.diagnostics.some((diagnostic) => diagnostic.code === code)).toBe(true);
  });

  it("enforces feature count before materializing normalized records", () => {
    const result = inspectGeoJson(
      utf8Source(
        featureCollection([
          { type: "Feature", geometry: null, properties: { name: "a" } },
          { type: "Feature", geometry: null, properties: { name: "b" } },
        ]),
      ),
      { limits: { maxRecords: 1 } },
    );

    expect(result.accepted).toBe(false);
    expect(result.recordCount).toBe(2);
    expect(result.diagnostics.some(({ code }) => code === "TOO_MANY_RECORDS")).toBe(true);
  });

  it("warns on formula-like properties and rejects overlong or NUL properties", () => {
    const result = inspectGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: null,
            properties: { formula: "=CMD()", nul: "bad\u0000value", long: "abcd" },
          },
        ]),
      ),
      { limits: { maxFieldLength: 3 } },
    );

    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["FORMULA_INJECTION_RISK", "NUL_CHARACTER", "FIELD_TOO_LONG"]),
    );
  });

  it("exempts plain numeric strings while retaining formula warnings", () => {
    const result = inspectGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: null,
            properties: {
              formula: "=SUM(A1)",
              command: "@cmd",
              minusFormula: "-=x",
              plusFormula: "+x",
              malformedNumber: "-97.4.6",
              negativeNumber: "-0.5",
              positiveNumber: "  +12  ",
              exponent: "1e-5",
            },
          },
        ]),
      ),
    );
    const warnings = result.diagnostics.filter(({ code }) => code === "FORMULA_INJECTION_RISK");

    expect(warnings.map(({ field }) => field)).toEqual([
      "formula",
      "command",
      "minusFormula",
      "plusFormula",
      "malformedNumber",
    ]);
  });
});

describe("GeoJSON preview and normalization", () => {
  it("does not warn about plain negative coordinate strings", () => {
    const result = previewGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: null,
            properties: { name: "Fort Worth", latitude: "32.75549", longitude: "-97.49606" },
          },
        ]),
      ),
      {
        mapping: {
          kind: "site",
          name: "name",
          latitude: "latitude",
          longitude: "longitude",
        },
      },
    );

    expect(result.diagnostics).toEqual([]);
  });

  it("uses Point geometry for site coordinates", () => {
    const result = previewGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [-105.25, 40.5, 1_500] },
            properties: { siteId: "s1", label: "North" },
          },
        ]),
      ),
      { mapping: { kind: "site", externalKey: "siteId", name: "label" } },
    );

    expect(result.accepted).toBe(true);
    expect(result.records[0]).toMatchObject({
      kind: "site",
      sourceExternalKey: "s1",
      name: "North",
      longitudeDegrees: -105.25,
      latitudeDegrees: 40.5,
    });
  });

  it("allows explicit coordinate property mapping to override geometry", () => {
    const result = previewGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [0, 0] },
            properties: { name: "North", latitude: 40, longitude: -105 },
          },
        ]),
      ),
      {
        mapping: {
          kind: "site",
          name: "name",
          latitude: "latitude",
          longitude: "longitude",
        },
      },
    );

    expect(result.records[0]).toMatchObject({ latitudeDegrees: 40, longitudeDegrees: -105 });
  });

  it("rejects object-valued mapped properties without coercing them", () => {
    const result = previewGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: null,
            properties: { name: { nested: "not scalar" } },
          },
        ]),
      ),
      { mapping: { kind: "site", name: "name" } },
    );

    expect(result.records).toEqual([]);
    expect(result.diagnostics.some(({ code }) => code === "NON_SCALAR_VALUE")).toBe(true);
  });

  it("does not mutate object prototypes when adversarial property names are present", () => {
    const text =
      '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":null,"properties":{"__proto__":"safe","constructor":"also-safe","name":"Tower"}}]}';
    const before = ({} as { polluted?: unknown }).polluted;
    const result = previewGeoJson(utf8Source(text), {
      mapping: { kind: "site", externalKey: "__proto__", name: "name" },
    });

    expect(result.records[0]).toMatchObject({ sourceExternalKey: "safe", name: "Tower" });
    expect(({} as { polluted?: unknown }).polluted).toBe(before);
  });

  it("rejects out-of-range Point coordinates", () => {
    const result = previewGeoJson(
      utf8Source(
        featureCollection([
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [-200, 95] },
            properties: { name: "Invalid" },
          },
        ]),
      ),
      { mapping: { kind: "site", name: "name" } },
    );

    expect(result.records).toEqual([]);
    expect(
      result.diagnostics.filter(({ code }) => code === "COORDINATE_OUT_OF_RANGE"),
    ).toHaveLength(2);
  });
});
