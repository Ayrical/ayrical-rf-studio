import { afterEach, describe, expect, it, vi } from "vitest";
import { writeSuccess } from "../src/output.js";
import type { CliOptions } from "../src/types.js";

function options(overrides: Partial<CliOptions> = {}): CliOptions {
  return {
    actorType: "human",
    dryRun: false,
    help: false,
    json: false,
    quiet: false,
    readOnly: false,
    setDefault: false,
    verbose: false,
    yes: false,
    ...overrides,
  };
}

function capture(command: string, data: unknown, overrides: Partial<CliOptions> = {}): string {
  let output = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown) => {
    output += String(chunk);
    return true;
  }) as typeof process.stdout.write);
  writeSuccess(command, data, options(overrides));
  return output;
}

afterEach(() => vi.restoreAllMocks());

describe("terminal-native success output", () => {
  it("puts a blocking preview warning ahead of the detailed JSON", () => {
    const output = capture("import preview", {
      accepted: true,
      applicable: false,
      base_revision: 4,
      statistics: {
        candidateRecords: 2,
        acceptedRecords: 1,
        rejectedRecords: 1,
        duplicateRecords: 0,
      },
      diagnostics: [{ severity: "error", code: "BAD_ROW", message: "Bad row" }],
      application_issues: ["Import contains error diagnostics"],
    });
    expect(output.startsWith("Cannot apply: 1 blocking error.\n")).toBe(true);
    expect(output).toContain("Records: 2 candidates, 1 accepted, 1 rejected, 0 duplicates");
    expect(output).toContain("Diagnostics: 1 errors, 0 warnings");
    expect(output).toContain("Revision: 4");
    expect(output).toContain("Next: Resolve the blocking errors");
    expect(output).toContain("\n\nDetails:\n{");
  });

  it("leads a clean preview with readiness and its apply command", () => {
    const output = capture("import preview", {
      accepted: true,
      applicable: true,
      base_revision: 2,
      statistics: {
        candidateRecords: 3,
        acceptedRecords: 3,
        rejectedRecords: 0,
        duplicateRecords: 0,
      },
      diagnostics: [{ severity: "warning", code: "NOTICE", message: "Review" }],
      application_issues: [],
    });
    expect(output.startsWith("Ready to apply.\n")).toBe(true);
    expect(output).toContain("Diagnostics: 0 errors, 1 warnings");
    expect(output).toContain("Next: Run 'rf-studio import apply'");
  });

  it.each([
    [
      "import inspect",
      { accepted: true, recordCount: 7, diagnostics: [] },
      ["Records: 7", "OK: yes", "Next: Run 'rf-studio import preview'"],
    ],
    [
      "import apply",
      { committed_revision: 5, applied_import: { record_count: 7 } },
      ["Records: 7", "Revision: 5", "Next: Run 'rf-studio project validate'"],
    ],
    [
      "project validate",
      { valid: true, revision: 5, transactions: 5 },
      ["Valid: yes", "Revision: 5", "Next: Run 'rf-studio project info'"],
    ],
    [
      "project info",
      { project: { name: "Backhaul" }, revision: 5, entity_counts: { sites: 2, links: 1 } },
      ["Project: Backhaul", "Records: 3 entities", "Revision: 5", "OK: yes"],
    ],
  ])("summarizes %s before retaining details", (command, data, expected) => {
    const output = capture(command, data);
    for (const text of expected) expect(output).toContain(text);
    expect(output).toContain("\n\nDetails:\n{");
  });

  it("preserves JSON and quiet output behavior", () => {
    const data = { accepted: true, recordCount: 1, diagnostics: [] };
    expect(capture("import inspect", data, { json: true })).toBe(
      `${JSON.stringify({ schema_version: 1, ok: true, command: "import inspect", data })}\n`,
    );
    vi.restoreAllMocks();
    expect(capture("import inspect", data, { quiet: true })).toBe("");
  });
});
