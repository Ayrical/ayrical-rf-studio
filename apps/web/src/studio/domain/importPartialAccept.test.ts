import { type ImportFieldMapping, type ImportSource, previewImport } from "@ayrical-rf/import-core";
import { assertApplicableSitePreview } from "@ayrical-rf/import-project";
import { describe, expect, it } from "vitest";
import {
  augmentReasonWithExclusions,
  buildDerivedPreview,
  collectFailingRows,
  planPartialAccept,
} from "./importPartialAccept";

const SITE_MAPPING: ImportFieldMapping = {
  kind: "site",
  name: "name",
  externalKey: "id",
  latitude: "lat",
  longitude: "lon",
};

function source(text: string): ImportSource {
  return { bytes: new TextEncoder().encode(text), fileName: "sites.csv" };
}

function sitePreview(text: string, mapping: ImportFieldMapping = SITE_MAPPING) {
  return previewImport(source(text), "csv", { mapping });
}

describe("import partial accept", () => {
  it("surfaces a rejected row as a blocker and applies the rest only once it is excluded", () => {
    // One malformed row (empty required name) must not block the other 1 — but only through a
    // conscious, audited exclusion, never a silent drop.
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\n");
    expect(preview.statistics.rejectedRecords).toBe(1);

    const blocked = planPartialAccept(preview, new Set());
    expect(blocked.failingRows).toHaveLength(1);
    expect(blocked.failingRows[0]).toMatchObject({
      recordIndex: 1,
      code: "REQUIRED_VALUE_MISSING",
      category: "rejected",
      inRecords: false,
    });
    expect(blocked.blockers).toEqual([
      expect.objectContaining({
        category: "rejected",
        label: "1 rejected row",
        firstRecordIndex: 1,
      }),
    ]);
    expect(blocked.clearedOfRowBlockers).toBe(false);

    const cleared = planPartialAccept(preview, new Set([1]));
    expect(cleared.clearedOfRowBlockers).toBe(true);
    expect(cleared.appliedRecordCount).toBe(1);
    expect(cleared.candidateRecordCount).toBe(2);

    // The derived preview is genuinely clean, so the existing fail-closed apply path accepts it.
    expect(cleared.derivedPreview.statistics.rejectedRecords).toBe(0);
    expect(cleared.derivedPreview.diagnostics.some((d) => d.severity === "error")).toBe(false);
    expect(() => assertApplicableSitePreview(cleared.derivedPreview)).not.toThrow();
  });

  it("keeps a possible-duplicate in the applied set until the user excludes it", () => {
    // A soft duplicate (same identity, different key) is kept by the normalizer but still blocks the
    // clean gate. Excluding it shrinks the applied set by exactly that row.
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,Alpha,40,-105\n");
    expect(preview.statistics.duplicateRecords).toBe(1);
    expect(preview.records).toHaveLength(2);

    const row = collectFailingRows(preview)[0];
    expect(row).toMatchObject({
      code: "POSSIBLE_DUPLICATE_RECORD",
      category: "duplicate",
      inRecords: true,
    });

    const kept = planPartialAccept(preview, new Set());
    expect(kept.appliedRecordCount).toBe(2);
    expect(kept.clearedOfRowBlockers).toBe(false);

    const excluded = planPartialAccept(preview, new Set([1]));
    expect(excluded.appliedRecordCount).toBe(1);
    expect(excluded.clearedOfRowBlockers).toBe(true);
    expect(excluded.derivedPreview.records).toHaveLength(1);
    expect(excluded.derivedPreview.statistics.duplicateRecords).toBe(0);
  });

  it("classifies a hard duplicate external key as a duplicate blocker on the dropped row", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\na,Beta,41,-106\n");
    const rows = collectFailingRows(preview);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      recordIndex: 1,
      code: "DUPLICATE_EXTERNAL_KEY",
      category: "duplicate",
      inRecords: false,
    });
  });

  it("marks a file/mapping-level error unresolvable so partial accept is refused, not faked", () => {
    // A blocker with no record index cannot be fixed by excluding a row; the plan must say so rather
    // than let the user believe some exclusion will unblock the file.
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\n", {
      kind: "site",
      name: "missing_column",
      latitude: "lat",
      longitude: "lon",
    });
    const plan = planPartialAccept(preview, new Set([0, 1, 2]));
    expect(plan.hasUnresolvableError).toBe(true);
    expect(plan.clearedOfRowBlockers).toBe(false);
    expect(plan.blockers.some((blocker) => blocker.category === "unresolvable")).toBe(true);
  });

  it("records every excluded line and reason in the audit reason", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\n");
    const plan = planPartialAccept(preview, new Set([1]));
    const reason = augmentReasonWithExclusions("Import sites.csv", plan.excludedRows);
    // History and MCP consumers can see exactly what was left out and why.
    expect(reason).toBe("Import sites.csv — excluded 1 row: line 3 (REQUIRED_VALUE_MISSING)");
  });

  it("does not silently drop a genuine error diagnostic when building the derived preview", () => {
    // If a rejected row is NOT excluded, its error survives in the derived preview so the fail-closed
    // gate still refuses the import — exclusion is the only way past, never omission.
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\n");
    const derived = buildDerivedPreview(preview, new Set());
    expect(derived.diagnostics.some((d) => d.code === "REQUIRED_VALUE_MISSING")).toBe(true);
  });
});
