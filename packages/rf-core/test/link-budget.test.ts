import { describe, expect, it } from "vitest";
import { calculateLinkBudget, RfValidationError } from "../src/index.js";

describe("calculateLinkBudget", () => {
  it.each([
    ["uplink", 8, 5],
    ["downlink", 5, 8],
  ])("matches the published ITU-R M.2205 medium/large UAS %s budget", (_path, txGain, rxGain) => {
    // Independently published fixture: ITU-R M.2205 (2010), Table 1-12, p. 36.
    // https://www.itu.int/dms_pub/itu-r/opb/rep/R-REP-M.2205-2010-PDF-E.pdf
    const result = calculateLinkBudget({
      transmitPowerDbm: 40,
      transmitterCableLossDb: 1,
      transmitterAntennaGainDbi: txGain,
      pathLossDb: 134,
      receiverAntennaGainDbi: rxGain,
      receiverCableLossDb: 1,
    });

    expect(result.value.receivedPowerDbm).toBe(-83);
  });

  it("accounts for all gains and loss magnitudes", () => {
    const result = calculateLinkBudget({
      transmitPowerDbm: 20,
      transmitterCableLossDb: 1,
      transmitterMiscellaneousLossDb: 0.5,
      transmitterAntennaGainDbi: 25,
      pathLossDb: 120,
      receiverAntennaGainDbi: 25,
      receiverCableLossDb: 1,
      receiverMiscellaneousLossDb: 0.5,
      receiverSensitivityDbm: -85,
    });

    expect(result.value.effectiveIsotropicRadiatedPowerDbm).toBe(43.5);
    expect(result.value.receivedPowerDbm).toBe(-53);
    expect(result.value.fadeMarginDb).toBe(32);
    expect(result.value.meetsReceiverSensitivity).toBe(true);
    expect(result.value.totalSystemLossDb).toBe(123);
  });

  it("returns null sensitivity-derived values when sensitivity is absent", () => {
    const result = calculateLinkBudget({
      transmitPowerDbm: 10,
      transmitterAntennaGainDbi: 0,
      pathLossDb: 100,
      receiverAntennaGainDbi: 0,
    });

    expect(result.value.receivedPowerDbm).toBe(-90);
    expect(result.value.fadeMarginDb).toBeNull();
    expect(result.value.meetsReceiverSensitivity).toBeNull();
  });

  it("accepts negative antenna gain but rejects negative losses", () => {
    expect(
      calculateLinkBudget({
        transmitPowerDbm: 10,
        transmitterAntennaGainDbi: -3,
        pathLossDb: 100,
        receiverAntennaGainDbi: -3,
      }).value.receivedPowerDbm,
    ).toBe(-96);

    expect(() =>
      calculateLinkBudget({
        transmitPowerDbm: 10,
        transmitterCableLossDb: -1,
        transmitterAntennaGainDbi: 0,
        pathLossDb: 100,
        receiverAntennaGainDbi: 0,
      }),
    ).toThrow(RfValidationError);
  });

  it("preserves and deduplicates source provenance", () => {
    const source = { sourceId: "radio-1", sourceType: "catalog" as const, name: "Radio data" };
    const result = calculateLinkBudget({
      transmitPowerDbm: 10,
      transmitterAntennaGainDbi: 1,
      pathLossDb: 100,
      receiverAntennaGainDbi: 1,
      provenance: [source, source],
    });

    expect(result.provenance).toEqual([source]);
    expect(result.warnings).toEqual([]);
  });

  it("preserves corrected sources that differ only by checksum", () => {
    const original = {
      sourceId: "dem-tile",
      sourceType: "remote-dataset" as const,
      name: "DEM tile",
      version: "2026-07-14",
      checksum: "sha256:original",
    };
    const corrected = { ...original, checksum: "sha256:corrected" };
    const result = calculateLinkBudget({
      transmitPowerDbm: 10,
      transmitterAntennaGainDbi: 1,
      pathLossDb: 100,
      receiverAntennaGainDbi: 1,
      provenance: [original, corrected],
    });

    expect(result.provenance).toEqual([original, corrected]);
  });

  it("validates malformed provenance", () => {
    expect(() =>
      calculateLinkBudget({
        transmitPowerDbm: 10,
        transmitterAntennaGainDbi: 1,
        pathLossDb: 100,
        receiverAntennaGainDbi: 1,
        provenance: [
          {
            sourceId: "",
            sourceType: "manual",
            name: "",
            retrievedAt: "not-a-date",
            resolutionMeters: 0,
          },
        ],
      }),
    ).toThrow(RfValidationError);
  });
});
