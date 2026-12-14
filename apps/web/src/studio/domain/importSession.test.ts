import { describe, expect, it } from "vitest";
import {
  clearImportSession,
  type ImportSessionSnapshot,
  importSessionKey,
  loadImportSession,
  saveImportSession,
  snapshotIsResumable,
} from "./importSession";

function snapshot(fileName: string): ImportSessionSnapshot {
  return {
    fileName,
    format: "csv",
    source: undefined,
    inspection: undefined,
    kmlMigration: undefined,
    lppMigration: undefined,
    mapping: { kind: "site" },
    preview: undefined,
    previewRevision: undefined,
    previewScenarioId: undefined,
    reason: "Import survey",
    parentIds: {},
    deviceRole: "other",
    addressRole: "other",
    missingInterfaceKind: "",
  };
}

describe("import session store", () => {
  it("keys drafts by project and scenario so an unrelated project never resumes them", () => {
    expect(importSessionKey("project:a", "baseline")).not.toBe(
      importSessionKey("project:b", "baseline"),
    );
    expect(importSessionKey("project:a", "baseline")).not.toBe(
      importSessionKey("project:a", "alt"),
    );
  });

  it("round-trips a resumable draft and clears it explicitly", () => {
    const key = importSessionKey("project:save", "baseline");
    saveImportSession(key, snapshot("survey.csv"));
    expect(loadImportSession(key)?.fileName).toBe("survey.csv");
    clearImportSession(key);
    expect(loadImportSession(key)).toBeUndefined();
  });

  it("treats a draft with no chosen file as nothing to resume", () => {
    const key = importSessionKey("project:empty", "baseline");
    expect(snapshotIsResumable(snapshot(""))).toBe(false);
    // Saving an empty draft is a no-op / removal, never a stale resume.
    saveImportSession(key, snapshot(""));
    expect(loadImportSession(key)).toBeUndefined();
  });
});
