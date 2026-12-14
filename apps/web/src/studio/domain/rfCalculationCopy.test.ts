import { describe, expect, it } from "vitest";
import { calculationWarningMessage, missingCalculationInputMessage } from "./rfCalculationCopy";

describe("missingCalculationInputMessage", () => {
  it("explains a missing terrain type without exposing the durable audit path", () => {
    const message = missingCalculationInputMessage("inputs.terrainModel");

    expect(message).toBe(
      "Ayrical RF Studio needs a terrain type before it can calculate diffraction results. Average terrain is the only supported option right now.",
    );
    expect(message).not.toContain("inputs.");
    expect(message).not.toContain("classification");
  });

  it("uses safe generic copy for an unfamiliar backend field", () => {
    expect(missingCalculationInputMessage("inputs.futureInternalField")).toBe(
      "Add the missing link information before calculating these results.",
    );
  });

  it("keeps a warning explanation without its machine identifier", () => {
    expect(
      calculationWarningMessage(
        "P530_AVERAGE_TERRAIN_APPROXIMATION: This estimate has a known limitation.",
      ),
    ).toBe("This estimate has a known limitation.");
  });
});
