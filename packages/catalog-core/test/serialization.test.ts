import { describe, expect, it } from "vitest";
import type { CatalogRecord } from "../src/index.js";
import { exportCatalogJson, importCatalogJson, MANUFACTURER_PLACEHOLDERS } from "../src/index.js";

const provenance = [
  {
    id: "source",
    type: "regulatory-filing" as const,
    title: "FCC filing",
    redistributionRight: "unreviewed" as const,
  },
];

const additiveRecords: readonly CatalogRecord[] = [
  {
    schemaVersion: "1.0.0",
    recordType: "manufacturer",
    id: "manufacturer",
    lifecycle: "draft",
    revision: 1,
    provenance,
    name: "Manufacturer",
  },
  {
    schemaVersion: "1.0.0",
    recordType: "product",
    id: "product",
    lifecycle: "draft",
    revision: 1,
    provenance,
    manufacturerId: "manufacturer",
    model: "Radio",
    productType: "radio",
  },
  {
    schemaVersion: "1.0.0",
    recordType: "regulatory-variant",
    id: "regulatory",
    lifecycle: "draft",
    revision: 1,
    provenance,
    productId: "product",
    regionCode: "US",
    certifications: [
      {
        authority: "FCC",
        authorizationType: "certification",
        identifier: "ABC123",
        rulePart: "15.407",
      },
    ],
    authorizedFrequencyRanges: [{ minimumHz: 5_150_000_000, maximumHz: 5_850_000_000 }],
    conditions: ["DFS required"],
  },
  {
    schemaVersion: "1.0.0",
    recordType: "orderable-item",
    id: "orderable",
    lifecycle: "draft",
    revision: 1,
    provenance,
    manufacturerId: "manufacturer",
    partNumber: "PN-1",
    description: "Radio kit",
    category: "radio",
    productId: "product",
    regionCode: "US",
  },
  {
    schemaVersion: "1.0.0",
    recordType: "bom-rule",
    id: "rule",
    lifecycle: "draft",
    revision: 1,
    provenance,
    productId: "product",
    name: "Baseline",
    when: [],
    items: [
      {
        orderableItemId: "orderable",
        quantity: 1,
        quantityBasis: "per-end",
        necessity: "required",
        reason: "Every endpoint needs a radio.",
      },
    ],
    unsourcedRequirements: [
      {
        description: "Required adapter",
        reason: "The manufacturer publishes no orderable part number.",
      },
    ],
  },
];

const sparseAntenna: CatalogRecord = {
  schemaVersion: "1.0.0",
  recordType: "antenna",
  id: "antenna:sparse",
  lifecycle: "draft",
  revision: 1,
  provenance,
  manufacturerId: "manufacturer",
  model: "Published gain only",
  frequencyRanges: [{ minimumHz: 5_725_000_000, maximumHz: 5_850_000_000 }],
  peakGainDbi: 29.1,
};

describe("catalog JSON interchange", () => {
  it("round-trips an antenna without pattern points so missing manufacturer data stays explicit", () => {
    const imported = importCatalogJson(exportCatalogJson([...additiveRecords, sparseAntenna]));
    expect(imported.accepted).toBe(true);
    expect(imported.records).toContainEqual(sparseAntenna);
  });
  it("round-trips regulatory variants, orderable items, and BOM rules without losing evidence", () => {
    const exported = exportCatalogJson(additiveRecords);
    const imported = importCatalogJson(exported);
    expect(imported.accepted).toBe(true);
    expect(imported.records).toEqual(expect.arrayContaining([...additiveRecords]));
  });

  it("rejects certification without an identifier because a missing FCC ID is a data error", () => {
    const regulatory = additiveRecords.find((record) => record.recordType === "regulatory-variant");
    if (!regulatory) throw new Error("expected regulatory fixture");
    const result = importCatalogJson(
      JSON.stringify({
        schemaVersion: "1.0.0",
        exportVersion: "1.0.0",
        records: [
          ...additiveRecords.filter((record) => record.recordType !== "regulatory-variant"),
          {
            ...regulatory,
            certifications: [
              { authority: "FCC", authorizationType: "certification", rulePart: "15.407" },
            ],
          },
        ],
      }),
    );

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "REGULATORY_CERTIFICATION_IDENTIFIER_REQUIRED" }),
    );
  });

  it("rejects an SDoC identifier because any such FCC ID could only be fabricated", () => {
    const regulatory = additiveRecords.find((record) => record.recordType === "regulatory-variant");
    if (!regulatory) throw new Error("expected regulatory fixture");
    const result = importCatalogJson(
      JSON.stringify({
        schemaVersion: "1.0.0",
        exportVersion: "1.0.0",
        records: [
          ...additiveRecords.filter((record) => record.recordType !== "regulatory-variant"),
          {
            ...regulatory,
            certifications: [
              {
                authority: "FCC",
                authorizationType: "suppliers-declaration-of-conformity",
                identifier: "NOT-A-REAL-FCC-ID",
                rulePart: "101",
              },
            ],
          },
        ],
      }),
    );

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: "REGULATORY_SDOC_IDENTIFIER_FORBIDDEN" }),
    );
  });

  it("accepts SDoC without an identifier because Part 101 self-declaration creates none", () => {
    const regulatory = additiveRecords.find((record) => record.recordType === "regulatory-variant");
    if (!regulatory) throw new Error("expected regulatory fixture");
    const selfDeclared = {
      ...regulatory,
      certifications: [
        {
          authority: "FCC" as const,
          authorizationType: "suppliers-declaration-of-conformity" as const,
          rulePart: "101",
        },
      ],
    };

    expect(
      importCatalogJson(exportCatalogJson([selfDeclared, ...additiveRecords.slice(0, 2)])),
    ).toMatchObject({ accepted: true, diagnostics: [] });
  });

  it("refuses export when a BOM rule points at an absent procurement item", () => {
    expect(() =>
      exportCatalogJson(
        additiveRecords.filter(({ recordType }) => recordType !== "orderable-item"),
      ),
    ).toThrow(/CATALOG_REFERENCE_MISSING/u);
  });
  it("exports deterministic key and record ordering and round-trips", () => {
    const forward = exportCatalogJson(additiveRecords);
    const reverse = exportCatalogJson([...additiveRecords].reverse());
    expect(reverse).toBe(forward);
    expect(forward.endsWith("\n")).toBe(true);
    const imported = importCatalogJson(forward);
    expect(imported.accepted).toBe(true);
    expect(imported.records).toHaveLength(additiveRecords.length);
  });

  it.each([
    ["{", "CATALOG_JSON_INVALID"],
    ["[]", "CATALOG_BUNDLE_INVALID"],
    [
      JSON.stringify({
        schemaVersion: "1.0.0",
        exportVersion: "1.0.0",
        records: [{ __proto__: { polluted: true } }],
      }),
      "CATALOG_RECORD_INVALID",
    ],
  ])("rejects malformed input without mutating prototypes", (text, code) => {
    const before = ({} as { polluted?: unknown }).polluted;
    const result = importCatalogJson(text);
    expect(result.accepted).toBe(false);
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === code)).toBe(true);
    expect(({} as { polluted?: unknown }).polluted).toBe(before);
  });

  it("enforces size and record limits", () => {
    expect(importCatalogJson(" ".repeat(20), 10).diagnostics[0]?.code).toBe("CATALOG_TOO_LARGE");
    expect(
      importCatalogJson(exportCatalogJson(additiveRecords), 1_000_000, 2).diagnostics[0]?.code,
    ).toBe("CATALOG_TOO_MANY_RECORDS");
  });

  it("accepts distinct revisions of one identity and rejects duplicate exact revisions", () => {
    const record = MANUFACTURER_PLACEHOLDERS[0];
    if (!record) throw new Error("expected manufacturer fixture");
    const nextRevision = { ...record, revision: record.revision + 1 };
    const revisions = [nextRevision, record];
    const exported = exportCatalogJson(revisions);
    expect(exported).toBe(exportCatalogJson([...revisions].reverse()));
    expect(importCatalogJson(exported)).toMatchObject({ accepted: true, records: { length: 2 } });

    const duplicated = JSON.stringify({
      schemaVersion: "1.0.0",
      exportVersion: "1.0.0",
      records: [record, { ...record }],
    });
    const result = importCatalogJson(duplicated);
    expect(result.accepted).toBe(false);
    expect(result.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "CATALOG_REVISION_DUPLICATED", row: 2 }),
      ]),
    );
  });

  it("rejects unknown fields at bundle, record, and nested provenance boundaries", () => {
    const base = JSON.parse(exportCatalogJson(MANUFACTURER_PLACEHOLDERS)) as {
      records: Array<Record<string, unknown>>;
      extra?: unknown;
    };
    base.extra = "future-field";
    expect(importCatalogJson(JSON.stringify(base)).diagnostics[0]?.code).toBe(
      "CATALOG_BUNDLE_INVALID",
    );

    const recordExtra = JSON.parse(exportCatalogJson(MANUFACTURER_PLACEHOLDERS)) as {
      records: Array<Record<string, unknown>>;
    };
    if (recordExtra.records[0]) recordExtra.records[0].secret = "must not survive";
    expect(importCatalogJson(JSON.stringify(recordExtra)).diagnostics[0]?.code).toBe(
      "CATALOG_RECORD_INVALID",
    );

    const nestedExtra = JSON.parse(exportCatalogJson(MANUFACTURER_PLACEHOLDERS)) as {
      records: Array<{ provenance: Array<Record<string, unknown>> }>;
    };
    if (nestedExtra.records[0]?.provenance[0])
      nestedExtra.records[0].provenance[0].secret = "must not survive";
    expect(importCatalogJson(JSON.stringify(nestedExtra)).diagnostics[0]?.code).toBe(
      "CATALOG_RECORD_INVALID",
    );
  });

  it("rejects non-finite values during deterministic export", () => {
    const malformed = { ...MANUFACTURER_PLACEHOLDERS[0], revision: Number.NaN };
    expect(() =>
      exportCatalogJson([malformed as (typeof MANUFACTURER_PLACEHOLDERS)[number]]),
    ).toThrow();
  });
});
