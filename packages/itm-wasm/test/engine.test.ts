import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadEngine } from "../src/engine";
import { corpus, example, nativeCalculate, references } from "./cases";
import { compare } from "./compare";

const calculate = await loadEngine(
  readFileSync(new URL("../dist/rfstudio_itm_wasm.wasm", import.meta.url)),
);
describe("shared Rust/C++ compiled to WebAssembly", () => {
  it.each(references)("matches published NTIA loss within native fixture tolerance", ({
    input,
    referenceLoss,
  }) => {
    const response = calculate(input);
    expect(response.ok).toBe(true);
    if (!response.ok) throw new Error(response.error.message);
    if (response.result.basicTransmissionLossDb === null)
      throw new Error("NTIA reference returned model error");
    expect(Math.abs(response.result.basicTransmissionLossDb - referenceLoss)).toBeLessThanOrEqual(
      0.011,
    );
    expect(response.result.provenance.integration).toContain("WebAssembly");
    expect(response.result.provenance.sourceCommit).toBe(
      "183ad95bd813a8be11009df396e1c631356864b2",
    );
  });
  it("preserves native codes, messages, and all numeric fields over a deterministic broad corpus", () => {
    for (const input of corpus()) compare(calculate(input), nativeCalculate(input));
  });
  it("rejects invalid structures and product bounds through the same Rust validation", () => {
    const good = example;
    const cases: unknown[] = [
      { ...good, typo: true },
      { ...good, txHeightMeters: 0.49 },
      { ...good, rxHeightMeters: 3001 },
      { ...good, frequencyMhz: 19 },
      { ...good, refractivityNUnits: 401 },
      { ...good, relativePermittivity: 1 },
      { ...good, conductivitySPerMeter: 0 },
      { ...good, radioClimate: "invalid" },
      { ...good, terrainProfile: { spacingMeters: 500, elevationsMeters: [0, 0, 0] } },
      { ...good, terrainProfile: { spacingMeters: 1_000_001, elevationsMeters: [0, 0, 0] } },
      { ...good, terrainProfile: { spacingMeters: 1000, elevationsMeters: [0, 0] } },
      { ...good, terrainProfile: { spacingMeters: 1000, elevationsMeters: Array(100002).fill(0) } },
      { ...good, terrainProfile: { ...good.terrainProfile, extra: 1 } },
      { ...good, terrainProfile: { spacingMeters: 600, elevationsMeters: [0, Number.NaN, 0] } },
      { ...good, variability: { ...good.variability, timePercent: 0 } },
      { ...good, variability: { ...good.variability, situationPercent: 100 } },
      { ...good, variability: { ...good.variability, excludeLocationVariability: 1 } },
      { ...good, variability: { ...good.variability, typo: true } },
    ];
    for (const input of cases) {
      expect(calculate(input).ok).toBe(false);
      compare(calculate(input), nativeCalculate(input));
    }
  });
  it("preserves decoded model failures with null loss instead of inventing a result", () => {
    const input = {
      ...example,
      terrainProfile: { spacingMeters: 600, elevationsMeters: [20000, 20000, 20000] },
    };
    const response = calculate(input);
    compare(response, nativeCalculate(input));
    expect(response.ok && response.result.status).toBe("modelError");
    expect(response.ok && response.result.basicTransmissionLossDb).toBe(null);
  });
  it("accepts the maximum profile without a different native limit", () => {
    const input = {
      ...example,
      terrainProfile: { spacingMeters: 20, elevationsMeters: Array(100001).fill(100) },
    };
    compare(calculate(input), nativeCalculate(input));
    expect(calculate(input).ok).toBe(true);
  });
});
