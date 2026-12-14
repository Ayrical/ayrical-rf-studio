import { describe, expect, it } from "vitest";
import {
  channelWidthAuthorizationWarnings,
  findRegulatoryChannelWidthAuthorization,
  REGULATORY_CHANNEL_WIDTH_AUTHORIZATIONS,
} from "../src/index.js";

const FCC_11_GHZ_WIDTHS_HZ = [
  1_250_000, 2_500_000, 3_750_000, 5_000_000, 10_000_000, 30_000_000, 40_000_000, 80_000_000,
];

function warnings(channelWidthMHz: number) {
  return channelWidthAuthorizationWarnings({
    regionCode: "US",
    centerFrequencyHz: 11_000_000_000,
    channelWidthHz: channelWidthMHz * 1_000_000,
  });
}

describe("regulatory channel-width authorizations", () => {
  it("encodes exactly the FCC § 101.147(o) channel plan for the US 11 GHz band", () => {
    // This is a whitelist: adding a vendor width would incorrectly turn hardware capability into
    // legal authorization, while omitting a listed width would reject an FCC channel-plan entry.
    expect(REGULATORY_CHANNEL_WIDTH_AUTHORIZATIONS).toHaveLength(1);
    expect(findRegulatoryChannelWidthAuthorization("US", 11_000_000_000)).toEqual({
      regionCode: "US",
      authority: "FCC",
      bandLabel: "11 GHz (10.7–11.7 GHz)",
      frequencyRange: { minimumHz: 10_700_000_000, maximumHz: 11_700_000_000 },
      authorizedChannelWidthsHz: FCC_11_GHZ_WIDTHS_HZ,
      citations: [
        "47 CFR § 101.109(c) (eCFR retrieved 2026-08-25)",
        "47 CFR § 101.147(o) (eCFR retrieved 2026-08-25)",
      ],
    });
  });

  it.each(
    FCC_11_GHZ_WIDTHS_HZ,
  )("does not warn for the %s Hz channel listed by FCC § 101.147(o)", (channelWidthHz) => {
    expect(warnings(channelWidthHz / 1_000_000)).toEqual([]);
  });

  it.each([
    112, 150, 160, 200, 224,
  ])("warns that %s MHz is outside the FCC 11 GHz plan while naming the legal set", (channelWidthMHz) => {
    // Table 25's platform-wide tags cannot override the band plan: every unlisted width must
    // fail safe, including FCC-tagged modes that are legal only in other bands.
    expect(warnings(channelWidthMHz)).toEqual([
      expect.objectContaining({
        severity: "warning",
        code: "CHANNEL_WIDTH_NOT_AUTHORIZED",
        field: "channelWidthHz",
        message: expect.stringContaining(
          `${channelWidthMHz} MHz is not FCC-authorized in the US 11 GHz (10.7–11.7 GHz) band`,
        ),
      }),
    ]);
    expect(warnings(channelWidthMHz)[0]?.message).toContain(
      "1.25, 2.5, 3.75, 5, 10, 30, 40, and 80 MHz",
    );
  });

  it("keeps an unlisted width advisory because an FCC waiver can authorize an exception", () => {
    const result = warnings(112);

    expect(result).toHaveLength(1);
    expect(result.every(({ severity }) => severity === "warning")).toBe(true);
    expect(result[0]?.message).toContain("You can still save it");
  });
});
