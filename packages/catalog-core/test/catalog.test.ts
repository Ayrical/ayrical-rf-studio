import { describe, expect, it } from "vitest";
import type {
  AntennaRecord,
  ManufacturerRecord,
  RadioPerformanceProfileRecord,
} from "../src/index.js";
import {
  CATALOG_SCHEMA_VERSION,
  canTransitionLifecycle,
  MANUFACTURER_PLACEHOLDERS,
  transitionCatalogRecord,
  validateCatalogRecord,
} from "../src/index.js";

const provenance = [
  {
    id: "src-1",
    type: "datasheet" as const,
    title: "Uploaded source",
    checksumSha256: "a".repeat(64),
  },
];
const manufacturer: ManufacturerRecord = {
  schemaVersion: CATALOG_SCHEMA_VERSION,
  recordType: "manufacturer",
  id: "m1",
  lifecycle: "draft",
  revision: 1,
  name: "Example",
  provenance,
};

describe("catalog validation", () => {
  it("accepts a performance table that states sensitivity but no capacity", () => {
    const profile: RadioPerformanceProfileRecord = {
      schemaVersion: CATALOG_SCHEMA_VERSION,
      recordType: "radio-performance-profile",
      id: "sensitivity-only",
      lifecycle: "draft",
      revision: 1,
      provenance,
      productId: "p1",
      name: "Sensitivity only",
      frequencyRanges: [{ minimumHz: 5_150_000_000, maximumHz: 5_925_000_000 }],
      performanceTable: [
        {
          channelWidthHz: 20_000_000,
          modulation: "Demo low",
          receiverSensitivityDbm: -90,
        },
        {
          channelWidthHz: 20_000_000,
          modulation: "Demo high",
          receiverSensitivityDbm: -65,
        },
      ],
    };
    const result = validateCatalogRecord(profile);
    expect(result.diagnostics).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("requires provenance on every record", () => {
    const result = validateCatalogRecord({ ...manufacturer, provenance: [] });
    expect(result.valid).toBe(false);
    expect(result.diagnostics.some(({ code }) => code === "PROVENANCE_REQUIRED")).toBe(true);
  });

  it("validates antenna ranges, normalized patterns, and gain/beamwidth consistency", () => {
    const antenna: AntennaRecord = {
      schemaVersion: CATALOG_SCHEMA_VERSION,
      recordType: "antenna",
      id: "a1",
      lifecycle: "draft",
      revision: 1,
      manufacturerId: "m1",
      model: "User model",
      provenance,
      frequencyRanges: [{ minimumHz: 5e9, maximumHz: 6e9 }],
      peakGainDbi: 50,
      horizontalBeamwidthDegrees: 360,
      verticalBeamwidthDegrees: 360,
      patternPoints: [
        { cut: "azimuth", angleDegrees: 0, relativeGainDb: -3 },
        { cut: "azimuth", angleDegrees: 0, relativeGainDb: 0 },
      ],
    };
    const result = validateCatalogRecord(antenna);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["DUPLICATE_PATTERN_ANGLE", "GAIN_BEAMWIDTH_INCONSISTENT"]),
    );
  });

  it("validates radio channel/modulation/capacity tables", () => {
    const profile: RadioPerformanceProfileRecord = {
      schemaVersion: CATALOG_SCHEMA_VERSION,
      recordType: "radio-performance-profile",
      id: "r1",
      lifecycle: "draft",
      revision: 1,
      productId: "p1",
      name: "Uploaded profile",
      provenance,
      frequencyRanges: [{ minimumHz: 5e9, maximumHz: 5.1e9 }],
      performanceTable: [
        {
          channelWidthHz: 20e6,
          modulation: "MCS 1",
          receiverSensitivityDbm: -80,
          capacityMbps: 100,
        },
        {
          channelWidthHz: 20e6,
          modulation: "MCS 1",
          receiverSensitivityDbm: -70,
          capacityMbps: 500,
        },
        {
          channelWidthHz: 200e6,
          modulation: "MCS X",
          receiverSensitivityDbm: -90,
          capacityMbps: 10,
        },
      ],
    };
    const result = validateCatalogRecord(profile);
    expect(result.valid).toBe(false);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        "DUPLICATE_PERFORMANCE_ROW",
        "IMPLAUSIBLE_SPECTRAL_EFFICIENCY",
        "CHANNEL_WIDER_THAN_BAND",
      ]),
    );
  });

  it("seed data contains only one fictional manufacturer and no technical records", () => {
    expect(MANUFACTURER_PLACEHOLDERS.map(({ name }) => name)).toEqual(["Example Radio"]);
    expect(
      MANUFACTURER_PLACEHOLDERS.every(
        (record) =>
          record.recordType === "manufacturer" &&
          record.lifecycle === "draft" &&
          validateCatalogRecord(record).valid,
      ),
    ).toBe(true);
    expect(
      MANUFACTURER_PLACEHOLDERS.every(
        (record) =>
          !("frequencyRanges" in record) &&
          !("peakGainDbi" in record) &&
          !("performanceTable" in record),
      ),
    ).toBe(true);
  });
});

describe("catalog lifecycle", () => {
  it("permits the publication workflow and records supplied audit facts", () => {
    expect(canTransitionLifecycle("draft", "validated")).toBe(true);
    expect(canTransitionLifecycle("draft", "published")).toBe(false);
    const next = transitionCatalogRecord(manufacturer, "validated", {
      actorId: "agent-1",
      occurredAt: "2026-07-14T12:00:00Z",
      reason: "Source checked",
    });
    expect(next).toMatchObject({ lifecycle: "validated", revision: 2 });
    expect(next.lifecycleHistory).toHaveLength(1);
    expect(manufacturer.lifecycle).toBe("draft");
  });

  it("requires a replacement when superseding", () => {
    expect(() =>
      transitionCatalogRecord({ ...manufacturer, lifecycle: "published" }, "superseded", {
        actorId: "a",
        occurredAt: "2026-07-14",
        reason: "replace",
      }),
    ).toThrow();
  });

  it("requires complete lifecycle history for publication and supersession", () => {
    const validated = transitionCatalogRecord(manufacturer, "validated", {
      actorId: "validator",
      occurredAt: "2026-07-14T12:00:00Z",
      reason: "validated",
    });
    const reviewed = transitionCatalogRecord(validated, "reviewed", {
      actorId: "reviewer",
      occurredAt: "2026-07-14T13:00:00Z",
      reason: "reviewed",
    });
    const published = transitionCatalogRecord(reviewed, "published", {
      actorId: "publisher",
      occurredAt: "2026-07-14T14:00:00Z",
      reason: "published",
    });
    const superseded = transitionCatalogRecord(published, "superseded", {
      actorId: "publisher",
      occurredAt: "2026-07-14T15:00:00Z",
      reason: "replaced",
      supersededById: "m2",
    });

    expect(validateCatalogRecord(published).valid).toBe(true);
    expect(validateCatalogRecord(superseded).valid).toBe(true);
    for (const record of [published, superseded])
      expect(validateCatalogRecord({ ...record, lifecycleHistory: [] }).diagnostics).toContainEqual(
        expect.objectContaining({ code: "LIFECYCLE_HISTORY_REQUIRED" }),
      );
    expect(
      validateCatalogRecord({
        ...published,
        lifecycleHistory: published.lifecycleHistory?.slice(1) ?? [],
      }).diagnostics,
    ).toContainEqual(expect.objectContaining({ code: "LIFECYCLE_HISTORY_ORIGIN_INVALID" }));
    expect(
      validateCatalogRecord({
        ...superseded,
        lifecycleHistory: superseded.lifecycleHistory?.slice(-1) ?? [],
      }).diagnostics,
    ).toContainEqual(expect.objectContaining({ code: "LIFECYCLE_HISTORY_ORIGIN_INVALID" }));
  });
});
