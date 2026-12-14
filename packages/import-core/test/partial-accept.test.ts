import { describe, expect, it } from "vitest";
import {
  type ImportFieldMapping,
  type ImportSource,
  planPartialAccept,
  prepareImportExclusions,
  previewImport,
  USER_EXCLUDED_ROW_CODE,
} from "../src/index.js";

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

function sitePreview(text: string) {
  return previewImport(source(text), "csv", { mapping: SITE_MAPPING });
}

describe("shared import row exclusions", () => {
  it("omits an excluded rejected row and records its physical line and diagnostic code", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\n");
    const prepared = prepareImportExclusions(preview, "Import sites.csv", [{ recordIndex: 1 }]);

    expect(prepared.preview.records).toHaveLength(1);
    expect(prepared.preview.diagnostics).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ recordIndex: 1 })]),
    );
    expect(prepared.reason).toBe(
      "Import sites.csv — excluded 1 row: line 3 (REQUIRED_VALUE_MISSING)",
    );
  });

  it("keeps every non-excluded error so the all-or-nothing gate still blocks", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\nc,,42,-107\n");
    const prepared = prepareImportExclusions(preview, "Import sites.csv", [{ recordIndex: 1 }]);

    expect(prepared.preview.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          code: "REQUIRED_VALUE_MISSING",
          recordIndex: 2,
        }),
      ]),
    );
  });

  it("returns the original preview and reason for an empty exclusion list", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\n");
    const prepared = prepareImportExclusions(preview, " Import sites.csv ", []);

    expect(prepared.preview).toBe(preview);
    expect(prepared.reason).toBe(" Import sites.csv ");
    expect(prepared.excludedRows).toEqual([]);
  });

  it("allows a normalized row with no diagnostic and audits the deterministic fallback code", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,Bravo,41,-106\n");
    const prepared = prepareImportExclusions(preview, "Import sites.csv", [{ recordIndex: 0 }]);

    expect(prepared.preview.records.map(({ sourceRecordIndex }) => sourceRecordIndex)).toEqual([1]);
    expect(prepared.excludedRows[0]?.code).toBe(USER_EXCLUDED_ROW_CODE);
    expect(prepared.reason).toBe(
      `Import sites.csv — excluded 1 row: record 1 (${USER_EXCLUDED_ROW_CODE})`,
    );
  });

  it("rejects duplicate or stale row identities instead of silently changing the request", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\n");
    expect(() =>
      prepareImportExclusions(preview, "Import sites.csv", [
        { recordIndex: 0 },
        { recordIndex: 0 },
      ]),
    ).toThrow("duplicated");
    expect(() =>
      prepareImportExclusions(preview, "Import sites.csv", [{ recordIndex: 99 }]),
    ).toThrow("not present in this preview");
  });

  it("keeps the desktop planner's blocker semantics while sharing the derived preview", () => {
    const preview = sitePreview("id,name,lat,lon\na,Alpha,40,-105\nb,,41,-106\n");
    expect(planPartialAccept(preview, new Set()).clearedOfRowBlockers).toBe(false);
    expect(planPartialAccept(preview, new Set([1]))).toMatchObject({
      clearedOfRowBlockers: true,
      appliedRecordCount: 1,
    });
  });
});
