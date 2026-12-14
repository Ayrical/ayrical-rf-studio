import { describe, expect, it } from "vitest";
import type {
  AntennaRecord,
  FirmwareVariantRecord,
  ManufacturerRecord,
  ProductRecord,
  RadioPerformanceProfileRecord,
} from "../src/index.js";
import * as catalog from "../src/index.js";

const manufacturer = catalog.MANUFACTURER_PLACEHOLDERS[0] as ManufacturerRecord;
const provenance = manufacturer.provenance;

function bundleJson(records: readonly unknown[]): string {
  return JSON.stringify({
    schemaVersion: catalog.CATALOG_SCHEMA_VERSION,
    exportVersion: "1.0.0",
    records,
  });
}

describe("audit governance regressions", () => {
  it("1 rejects header-only CSV and empty antenna patterns", () => {
    const parsed = catalog.parseAntennaPatternCsv("angle,azimuth_db\n", {
      angleUnit: "degrees",
      valueUnit: "dB",
      valueConvention: "attenuation",
    });
    const antenna: AntennaRecord = {
      schemaVersion: manufacturer.schemaVersion,
      recordType: "antenna",
      id: "a-empty",
      lifecycle: "draft",
      revision: 1,
      provenance,
      manufacturerId: manufacturer.id,
      model: "Empty",
      frequencyRanges: [{ minimumHz: 5_000_000_000, maximumHz: 6_000_000_000 }],
      peakGainDbi: 0,
      horizontalBeamwidthDegrees: 90,
      verticalBeamwidthDegrees: 90,
      patternPoints: [],
    };
    expect(parsed.accepted).toBe(false);
    expect(parsed.diagnostics).toContainEqual(
      expect.objectContaining({ code: "PATTERN_POINTS_REQUIRED" }),
    );
    expect(catalog.validateCatalogRecord(antenna)).toMatchObject({
      valid: false,
      diagnostics: expect.arrayContaining([
        expect.objectContaining({ code: "PATTERN_POINTS_REQUIRED" }),
      ]),
    });
  });

  it("2 limits supersededById to supersession and resolves it at bundle boundaries", () => {
    expect(() =>
      catalog.transitionCatalogRecord(manufacturer, "validated", {
        actorId: "audit",
        occurredAt: "2026-07-14T12:00:00Z",
        reason: "repro",
        supersededById: "bogus",
      }),
    ).toThrow(/only accepted/u);
    expect(
      catalog.validateCatalogRecord({ ...manufacturer, supersededById: "bogus" }).diagnostics,
    ).toContainEqual(expect.objectContaining({ code: "SUPERSEDED_TARGET_FORBIDDEN" }));

    const superseded = {
      ...manufacturer,
      id: "manufacturer:old",
      lifecycle: "superseded" as const,
      supersededById: "manufacturer:missing",
    };
    const imported = catalog.importCatalogJson(bundleJson([superseded]));
    expect(imported.accepted).toBe(false);
    expect(imported.diagnostics).toContainEqual(
      expect.objectContaining({ code: "CATALOG_REFERENCE_MISSING", field: "supersededById" }),
    );

    const published = catalog.transitionCatalogRecord(
      catalog.transitionCatalogRecord(
        catalog.transitionCatalogRecord({ ...manufacturer, id: superseded.id }, "validated", {
          actorId: "validator",
          occurredAt: "2026-07-14T10:00:00Z",
          reason: "validated",
        }),
        "reviewed",
        {
          actorId: "reviewer",
          occurredAt: "2026-07-14T11:00:00Z",
          reason: "reviewed",
        },
      ),
      "published",
      {
        actorId: "publisher",
        occurredAt: "2026-07-14T12:00:00Z",
        reason: "published",
      },
    );
    const successor = { ...manufacturer, id: "manufacturer:new", name: "New manufacturer" };
    const supersededWithHistory = catalog.transitionCatalogRecord(published, "superseded", {
      actorId: "publisher",
      occurredAt: "2026-07-14T13:00:00Z",
      reason: "replaced",
      supersededById: successor.id,
    });
    expect(
      catalog.importCatalogJson(catalog.exportCatalogJson([supersededWithHistory, successor]))
        .accepted,
    ).toBe(true);
  });

  it("3 accepts revision history, rejects exact collisions, and rejects dangling references", () => {
    const nextRevision = { ...manufacturer, revision: manufacturer.revision + 1 };
    expect(catalog.importCatalogJson(bundleJson([manufacturer, nextRevision])).accepted).toBe(true);

    const duplicate = catalog.importCatalogJson(bundleJson([manufacturer, { ...manufacturer }]));
    expect(duplicate.accepted).toBe(false);
    expect(duplicate.diagnostics).toContainEqual(
      expect.objectContaining({ code: "CATALOG_REVISION_DUPLICATED", row: 2 }),
    );

    const product: ProductRecord = {
      schemaVersion: manufacturer.schemaVersion,
      recordType: "product",
      id: "p1",
      lifecycle: "draft",
      revision: 1,
      provenance,
      manufacturerId: "missing-manufacturer",
      model: "Radio",
      productType: "radio",
    };
    const firmware: FirmwareVariantRecord = {
      schemaVersion: manufacturer.schemaVersion,
      recordType: "firmware-variant",
      id: "f1",
      lifecycle: "draft",
      revision: 1,
      provenance,
      productId: "missing-product",
      version: "1",
    };
    const profile: RadioPerformanceProfileRecord = {
      schemaVersion: manufacturer.schemaVersion,
      recordType: "radio-performance-profile",
      id: "r1",
      lifecycle: "draft",
      revision: 1,
      provenance,
      productId: "missing-product",
      name: "Profile",
      frequencyRanges: [{ minimumHz: 5_000_000_000, maximumHz: 6_000_000_000 }],
      performanceTable: [
        {
          channelWidthHz: 20_000_000,
          modulation: "MCS 1",
          receiverSensitivityDbm: -80,
          capacityMbps: 10,
        },
      ],
    };
    const dangling = catalog.importCatalogJson(bundleJson([product, firmware, profile]));
    expect(dangling.accepted).toBe(false);
    expect(
      dangling.diagnostics.filter(({ code }) => code === "CATALOG_REFERENCE_MISSING"),
    ).toHaveLength(3);

    const resolvedProduct = { ...product, manufacturerId: manufacturer.id };
    expect(catalog.importCatalogJson(bundleJson([manufacturer, resolvedProduct])).accepted).toBe(
      true,
    );
  });

  it("4 records review rejection while keeping published records supersede-only", () => {
    expect(catalog.canTransitionLifecycle("validated", "draft")).toBe(true);
    expect(catalog.canTransitionLifecycle("reviewed", "draft")).toBe(true);
    expect(catalog.canTransitionLifecycle("published", "draft")).toBe(false);

    const validated = catalog.transitionCatalogRecord(manufacturer, "validated", {
      actorId: "validator",
      occurredAt: "2026-07-14T12:00:00Z",
      reason: "initial validation",
    });
    const rejected = catalog.transitionCatalogRecord(validated, "draft", {
      actorId: "reviewer",
      occurredAt: "2026-07-14T13:00:00Z",
      reason: "source mismatch",
    });
    expect(rejected.lifecycleHistory?.at(-1)).toEqual({
      from: "validated",
      to: "draft",
      actorId: "reviewer",
      occurredAt: "2026-07-14T13:00:00Z",
      reason: "source mismatch",
    });

    const reviewed = catalog.transitionCatalogRecord(validated, "reviewed", {
      actorId: "reviewer",
      occurredAt: "2026-07-14T13:00:00Z",
      reason: "review complete",
    });
    expect(
      catalog.transitionCatalogRecord(reviewed, "draft", {
        actorId: "reviewer",
        occurredAt: "2026-07-14T14:00:00Z",
        reason: "later evidence invalidated review",
      }).lifecycle,
    ).toBe("draft");
  });

  it("5 rejects unknown fields, malformed history, and non-ISO transition dates", () => {
    const bundle = JSON.parse(catalog.exportCatalogJson([manufacturer])) as {
      records: Array<Record<string, unknown>>;
    };
    if (bundle.records[0]) bundle.records[0].smuggled = true;
    expect(catalog.importCatalogJson(JSON.stringify(bundle)).accepted).toBe(false);

    const badHistory = {
      ...manufacturer,
      lifecycleHistory: [
        {
          from: "draft" as const,
          to: "validated" as const,
          actorId: " ",
          occurredAt: "July 14, 2026",
          reason: " ",
        },
      ],
    };
    const imported = catalog.importCatalogJson(bundleJson([badHistory]));
    expect(imported.accepted).toBe(false);
    expect(imported.diagnostics.map(({ code }) => code)).toEqual(
      expect.arrayContaining([
        "LIFECYCLE_EVENT_AUDIT_FIELDS_REQUIRED",
        "LIFECYCLE_EVENT_DATE_INVALID",
        "LIFECYCLE_HISTORY_STATE_MISMATCH",
      ]),
    );
    expect(() =>
      catalog.transitionCatalogRecord(manufacturer, "validated", {
        actorId: "audit",
        occurredAt: "2026-07-14",
        reason: "repro",
      }),
    ).toThrow(/strict ISO-8601/u);
    expect(() =>
      catalog.transitionCatalogRecord(manufacturer, "validated", {
        actorId: "audit",
        occurredAt: "2026-02-29T12:00:00Z",
        reason: "invalid calendar day",
      }),
    ).toThrow(/strict ISO-8601/u);
  });

  it("6 returns structured consumption warnings for unsafe lifecycle states", () => {
    expect(catalog.catalogUsageWarnings(manufacturer)).toEqual([
      expect.objectContaining({
        code: "CATALOG_USAGE_DRAFT",
        confidence: "low",
        recordId: manufacturer.id,
      }),
    ]);
    expect(catalog.catalogUsageWarnings({ ...manufacturer, lifecycle: "validated" })).toEqual([
      expect.objectContaining({ code: "CATALOG_USAGE_VALIDATED", confidence: "provisional" }),
    ]);
    expect(catalog.catalogUsageWarnings({ ...manufacturer, lifecycle: "superseded" })).toEqual([
      expect.objectContaining({ code: "CATALOG_USAGE_SUPERSEDED", confidence: "obsolete" }),
    ]);
    expect(catalog.catalogUsageWarnings({ ...manufacturer, lifecycle: "reviewed" })).toEqual([]);
    expect(catalog.catalogUsageWarnings({ ...manufacturer, lifecycle: "published" })).toEqual([]);
  });

  it("7 refuses to export validation-invalid bundles", () => {
    expect(() => catalog.exportCatalogJson([{ ...manufacturer, provenance: [] }])).toThrow(
      /PROVENANCE_REQUIRED/u,
    );
    expect(() =>
      catalog.exportCatalogJson([{ ...manufacturer, smuggled: true } as ManufacturerRecord]),
    ).toThrow(/CATALOG_RECORD_INVALID/u);
  });

  it("8 prepares reusable cuts without changing interpolation behavior", () => {
    const points = [
      { cut: "azimuth" as const, angleDegrees: 0, relativeGainDb: 0 },
      { cut: "azimuth" as const, angleDegrees: 90, relativeGainDb: -10 },
    ];
    const prepared = catalog.prepareAntennaPattern(points);
    expect(prepared).not.toBeNull();
    if (prepared === null) throw new Error("expected prepared pattern");
    for (const angle of [-1, 0, 45, 90, 180, 315, 359, 360])
      expect(catalog.interpolatePreparedPattern(prepared, "azimuth", angle)).toBeCloseTo(
        catalog.interpolatePattern(points, "azimuth", angle) as number,
        12,
      );
    expect(catalog.interpolatePreparedPattern(prepared, "azimuth", 315)).toBeCloseTo(-1.6666667, 5);
    expect(catalog.interpolatePreparedPattern(prepared, "elevation", 0)).toBeNull();
  });
});
