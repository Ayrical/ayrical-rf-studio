import { describe, expect, it } from "vitest";
import { fuzzyMatch } from "./fuzzy";

describe("fuzzyMatch", () => {
  it("matches a subsequence and rejects a non-subsequence", () => {
    expect(fuzzyMatch("svp", "Save project").matched).toBe(true);
    expect(fuzzyMatch("zzz", "Save project").matched).toBe(false);
  });

  it("treats an empty query as matching everything, so the palette shows a default list", () => {
    expect(fuzzyMatch("  ", "anything")).toEqual({ matched: true, score: 0, indices: [] });
  });

  it("ranks a word-boundary prefix above an interior match", () => {
    // Keyboard-first ranking: typing 'sa' should prefer 'Save' (prefix) over 'Scenarios'.
    const save = fuzzyMatch("sa", "Save project");
    const scenarios = fuzzyMatch("sa", "Scenarios");
    expect(save.matched && scenarios.matched).toBe(true);
    expect(save.score).toBeGreaterThan(scenarios.score);
  });

  it("returns matched indices for highlighting", () => {
    expect(fuzzyMatch("hist", "History & audit").indices).toEqual([0, 1, 2, 3]);
  });
});
