import type { CatalogRecord, CatalogUsageWarning } from "./types.js";

/** Warnings calculation layers should attach when consuming non-published catalog data. */
export function catalogUsageWarnings(record: CatalogRecord): readonly CatalogUsageWarning[] {
  const identity = { recordId: record.id, recordType: record.recordType } as const;
  if (record.lifecycle === "draft")
    return [
      {
        ...identity,
        severity: "warning",
        code: "CATALOG_USAGE_DRAFT",
        lifecycle: "draft",
        confidence: "low",
        message:
          "Draft catalog data has not been validated or reviewed; calculations using it have low confidence.",
      },
    ];
  if (record.lifecycle === "validated")
    return [
      {
        ...identity,
        severity: "warning",
        code: "CATALOG_USAGE_VALIDATED",
        lifecycle: "validated",
        confidence: "provisional",
        message:
          "Validated catalog data has not completed independent review or publication; calculation results are provisional.",
      },
    ];
  if (record.lifecycle === "superseded")
    return [
      {
        ...identity,
        severity: "warning",
        code: "CATALOG_USAGE_SUPERSEDED",
        lifecycle: "superseded",
        confidence: "obsolete",
        message:
          "This catalog record is superseded; calculation results may use obsolete equipment data.",
      },
    ];
  return [];
}
