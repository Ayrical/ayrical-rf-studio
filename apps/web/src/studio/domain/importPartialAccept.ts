// Compatibility seam for existing desktop imports and tests. The implementation lives in
// import-core so desktop, CLI, and MCP share identical exclusion and audit semantics.

export type {
  FailingRow,
  FailingRowCategory,
  ImportBlocker,
  PartialAcceptPlan,
} from "@ayrical-rf/import-core";
export {
  augmentReasonWithExclusions,
  buildDerivedPreview,
  collectFailingRows,
  planPartialAccept,
  unresolvableImportErrors,
} from "@ayrical-rf/import-core";
