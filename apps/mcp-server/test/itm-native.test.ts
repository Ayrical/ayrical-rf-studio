import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calculateNativeItm,
  decodeItmHelperResponse,
  itmPartialParametersSchema,
} from "../src/itm-native.js";

vi.mock("node:child_process", () => ({ spawnSync: vi.fn() }));
const input = {
  txHeightMeters: 30,
  rxHeightMeters: 30,
  frequencyMhz: 6000,
  radioClimate: "continentalTemperate" as const,
  refractivityNUnits: 301,
  polarization: "vertical" as const,
  relativePermittivity: 15,
  conductivitySPerMeter: 0.005,
  variability: {
    mode: "accidental" as const,
    excludeLocationVariability: false,
    excludeSituationVariability: false,
    timePercent: 50,
    locationPercent: 50,
    situationPercent: 50,
  },
  terrainProfile: { spacingMeters: 600, elevationsMeters: [100, 100, 100] },
};

describe("native ITM process boundary", () => {
  afterEach(() => vi.resetAllMocks());
  it("requires explicit environmental and variability values without allowing terrain paths or unknown knobs", () => {
    expect(itmPartialParametersSchema.parse({})).toEqual({});
    expect(() => itmPartialParametersSchema.parse({ terrainProfile: "/tmp/profile" })).toThrow();
    expect(() =>
      itmPartialParametersSchema.parse({
        variability: {
          mode: "accidental",
          timePercent: 50,
          locationPercent: 50,
          situationPercent: 50,
        },
      }),
    ).toThrow();
    expect(() => itmPartialParametersSchema.parse({ refractivityNUnits: 0 })).toThrow();
  });
  it.each([
    ["not-json", 0],
    [
      JSON.stringify({
        schemaVersion: 2,
        ok: false,
        error: { code: "invalidInput", message: "bad" },
      }),
      3,
    ],
    [
      JSON.stringify({
        schemaVersion: 1,
        ok: false,
        error: { code: "invalidInput", message: "bad" },
      }),
      0,
    ],
    [
      JSON.stringify({
        schemaVersion: 1,
        ok: true,
        result: { status: "success", basicTransmissionLossDb: 0 },
      }),
      0,
    ],
  ] as const)("fails closed on malformed, version-mismatched, or inconsistent helper output", (stdout, status) => {
    expect(() => decodeItmHelperResponse(stdout, status)).toThrow();
  });
  it("bounds the process and surfaces timeout/output errors rather than a usable loss", () => {
    vi.mocked(spawnSync).mockReturnValue({
      error: new Error("ETIMEDOUT"),
      status: null,
      signal: "SIGKILL",
      stdout: "",
      stderr: "",
      pid: 1,
      output: [],
    });
    expect(() => calculateNativeItm(input)).toThrow(/ETIMEDOUT/);
    expect(spawnSync).toHaveBeenCalledWith(
      expect.stringContaining("rfstudio-itm-helper"),
      [],
      expect.objectContaining({
        timeout: 30000,
        maxBuffer: 1024 * 1024,
        killSignal: "SIGKILL",
        input: JSON.stringify(input),
      }),
    );
  });
});
