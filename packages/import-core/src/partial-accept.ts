import type { ImportDiagnostic, ImportPreview } from "./types.js";

/** Stable zero-based row identity exposed by import previews and accepted by every apply surface. */
export interface ImportRowExclusion {
  readonly recordIndex: number;
}

export type FailingRowCategory = "rejected" | "duplicate";

export interface ExcludedImportRow {
  /** Zero-based data-record index — the shared key between diagnostics and normalized records. */
  readonly recordIndex: number;
  /** One-based physical source line, when the parser knew it (shown to humans, used in the audit). */
  readonly sourceLine?: number;
  readonly code: string;
  readonly message: string;
  readonly category: FailingRowCategory;
  /** True when the row survived normalization and sits in `preview.records`. */
  readonly inRecords: boolean;
}

/** Compatibility name used by the desktop's existing partial-accept view model. */
export type FailingRow = ExcludedImportRow;

export interface ImportBlocker {
  readonly category: FailingRowCategory | "unresolvable" | "coordinates";
  readonly label: string;
  readonly reason: string;
  readonly firstRecordIndex?: number;
}

export class ImportExclusionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportExclusionError";
  }
}

const DUPLICATE_CODES = new Set(["DUPLICATE_EXTERNAL_KEY", "POSSIBLE_DUPLICATE_RECORD"]);
export const USER_EXCLUDED_ROW_CODE = "USER_EXCLUDED_ROW";

function categoryFor(code: string): FailingRowCategory {
  return DUPLICATE_CODES.has(code) ? "duplicate" : "rejected";
}

function primaryDiagnostic(diagnostics: readonly ImportDiagnostic[]): ImportDiagnostic | undefined {
  return diagnostics.find((diagnostic) => diagnostic.severity === "error") ?? diagnostics[0];
}

/**
 * One entry per row that blocks a clean import. When a row has several diagnostics, the first error
 * wins over a warning so the audit names the condition that actually rejected it.
 */
export function collectFailingRows(preview: ImportPreview): ExcludedImportRow[] {
  const inRecords = new Set(preview.records.map((record) => record.sourceRecordIndex));
  const byRecord = new Map<number, ImportDiagnostic>();
  for (const diagnostic of preview.diagnostics) {
    if (diagnostic.recordIndex === undefined) continue;
    const blocking =
      diagnostic.severity === "error" || diagnostic.code === "POSSIBLE_DUPLICATE_RECORD";
    if (!blocking) continue;
    const existing = byRecord.get(diagnostic.recordIndex);
    if (!existing || (existing.severity !== "error" && diagnostic.severity === "error")) {
      byRecord.set(diagnostic.recordIndex, diagnostic);
    }
  }
  return [...byRecord.entries()]
    .sort(([a], [b]) => a - b)
    .map(([recordIndex, diagnostic]) => ({
      recordIndex,
      ...(diagnostic.sourceLine === undefined ? {} : { sourceLine: diagnostic.sourceLine }),
      code: diagnostic.code,
      message: diagnostic.message,
      category: categoryFor(diagnostic.code),
      inRecords: inRecords.has(recordIndex),
    }));
}

/** Error diagnostics with no row identity cannot be fixed by excluding a row. */
export function unresolvableImportErrors(preview: ImportPreview): ImportDiagnostic[] {
  return preview.diagnostics.filter(
    (diagnostic) => diagnostic.recordIndex === undefined && diagnostic.severity === "error",
  );
}

function resolveExcludedRows(
  preview: ImportPreview,
  exclusions: readonly ImportRowExclusion[],
): ExcludedImportRow[] {
  const records = new Set(preview.records.map((record) => record.sourceRecordIndex));
  const diagnostics = new Map<number, ImportDiagnostic[]>();
  for (const diagnostic of preview.diagnostics) {
    if (diagnostic.recordIndex === undefined) continue;
    const rowDiagnostics = diagnostics.get(diagnostic.recordIndex) ?? [];
    rowDiagnostics.push(diagnostic);
    diagnostics.set(diagnostic.recordIndex, rowDiagnostics);
  }

  const seen = new Set<number>();
  return exclusions.map(({ recordIndex }) => {
    if (!Number.isSafeInteger(recordIndex) || recordIndex < 0) {
      throw new ImportExclusionError(
        "Import exclusion recordIndex must be a non-negative integer.",
      );
    }
    if (seen.has(recordIndex)) {
      throw new ImportExclusionError(`Import exclusion recordIndex ${recordIndex} is duplicated.`);
    }
    seen.add(recordIndex);
    const inRecords = records.has(recordIndex);
    const rowDiagnostics = diagnostics.get(recordIndex) ?? [];
    if (!inRecords && rowDiagnostics.length === 0) {
      throw new ImportExclusionError(
        `Import exclusion recordIndex ${recordIndex} is not present in this preview.`,
      );
    }
    const diagnostic = primaryDiagnostic(rowDiagnostics);
    const code = diagnostic?.code ?? USER_EXCLUDED_ROW_CODE;
    return {
      recordIndex,
      ...(diagnostic?.sourceLine === undefined ? {} : { sourceLine: diagnostic.sourceLine }),
      code,
      message: diagnostic?.message ?? "Row explicitly excluded by the importer.",
      category: categoryFor(code),
      inRecords,
    };
  });
}

function humanLine(row: ExcludedImportRow): string {
  return row.sourceLine === undefined ? `record ${row.recordIndex + 1}` : `line ${row.sourceLine}`;
}

/** Build the honest preview that reaches the existing all-or-nothing create-only apply gate. */
export function buildDerivedPreview(
  preview: ImportPreview,
  excluded: ReadonlySet<number>,
): ImportPreview {
  const records = preview.records.filter((record) => !excluded.has(record.sourceRecordIndex));
  const diagnostics = preview.diagnostics.filter(
    (diagnostic) => diagnostic.recordIndex === undefined || !excluded.has(diagnostic.recordIndex),
  );
  return {
    ...preview,
    records,
    diagnostics,
    statistics: {
      candidateRecords: preview.statistics.candidateRecords,
      acceptedRecords: records.length,
      rejectedRecords: 0,
      duplicateRecords: 0,
    },
  };
}

/** Append excluded source rows and deterministic reason codes to the transaction reason. */
export function augmentReasonWithExclusions(
  reason: string,
  excludedRows: readonly ExcludedImportRow[],
): string {
  if (excludedRows.length === 0) return reason;
  const detail = excludedRows
    .slice()
    .sort((a, b) => a.recordIndex - b.recordIndex)
    .map((row) => `${humanLine(row)} (${row.code})`)
    .join(", ");
  const base = reason.trim();
  const noun = excludedRows.length === 1 ? "row" : "rows";
  return `${base} — excluded ${excludedRows.length} ${noun}: ${detail}`;
}

export interface PreparedImportExclusions {
  readonly preview: ImportPreview;
  readonly reason: string;
  readonly excludedRows: readonly ExcludedImportRow[];
}

/** The single application boundary used by desktop, CLI, and MCP. */
export function prepareImportExclusions(
  preview: ImportPreview,
  reason: string,
  exclusions: readonly ImportRowExclusion[] = [],
): PreparedImportExclusions {
  if (exclusions.length === 0) return { preview, reason, excludedRows: [] };
  const excludedRows = resolveExcludedRows(preview, exclusions);
  const excludedIndexes = new Set(excludedRows.map(({ recordIndex }) => recordIndex));
  return {
    preview: buildDerivedPreview(preview, excludedIndexes),
    reason: augmentReasonWithExclusions(reason, excludedRows),
    excludedRows,
  };
}

export interface PartialAcceptPlan {
  readonly failingRows: readonly ExcludedImportRow[];
  readonly outstandingRows: readonly ExcludedImportRow[];
  readonly excludedRows: readonly ExcludedImportRow[];
  readonly hasUnresolvableError: boolean;
  readonly clearedOfRowBlockers: boolean;
  readonly appliedRecordCount: number;
  readonly candidateRecordCount: number;
  readonly derivedPreview: ImportPreview;
  readonly blockers: readonly ImportBlocker[];
}

/** Pure planner rendered by the desktop import panel. */
export function planPartialAccept(
  preview: ImportPreview,
  excluded: ReadonlySet<number>,
): PartialAcceptPlan {
  const failingRows = collectFailingRows(preview);
  const knownRows = new Set([
    ...preview.records.map((record) => record.sourceRecordIndex),
    ...preview.diagnostics.flatMap((diagnostic) =>
      diagnostic.recordIndex === undefined ? [] : [diagnostic.recordIndex],
    ),
  ]);
  const excludedRows = resolveExcludedRows(
    preview,
    [...excluded]
      .filter((recordIndex) => knownRows.has(recordIndex))
      .map((recordIndex) => ({ recordIndex })),
  );
  const outstandingRows = failingRows.filter((row) => !excluded.has(row.recordIndex));
  const hasUnresolvableError = unresolvableImportErrors(preview).length > 0;
  const derivedPreview = buildDerivedPreview(preview, excluded);

  const blockers: ImportBlocker[] = [];
  for (const category of ["rejected", "duplicate"] as const) {
    const rows = outstandingRows.filter((row) => row.category === category);
    if (rows.length === 0) continue;
    const noun = rows.length === 1 ? "row" : "rows";
    blockers.push({
      category,
      label: `${rows.length} ${category} ${noun}`,
      reason:
        category === "rejected"
          ? "These rows failed validation and cannot be imported. Exclude them to apply the rest."
          : "These rows duplicate another record. Exclude them to apply the rest.",
      ...(rows[0] === undefined ? {} : { firstRecordIndex: rows[0].recordIndex }),
    });
  }
  if (hasUnresolvableError) {
    blockers.push({
      category: "unresolvable",
      label: "File-level error",
      reason:
        "This file has an error that is not tied to a single row. Fix the source file and preview again.",
    });
  }

  return {
    failingRows,
    outstandingRows,
    excludedRows,
    hasUnresolvableError,
    clearedOfRowBlockers: outstandingRows.length === 0 && !hasUnresolvableError,
    appliedRecordCount: derivedPreview.records.length,
    candidateRecordCount: preview.statistics.candidateRecords,
    derivedPreview,
    blockers,
  };
}
