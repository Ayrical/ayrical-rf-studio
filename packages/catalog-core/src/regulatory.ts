import type {
  CatalogDiagnostic,
  FrequencyRange,
  RegionCode,
  RegulatoryAuthority,
} from "./types.js";

export interface RegulatoryChannelWidthAuthorization {
  readonly regionCode: RegionCode;
  readonly authority: RegulatoryAuthority;
  readonly bandLabel: string;
  readonly frequencyRange: FrequencyRange;
  readonly authorizedChannelWidthsHz: readonly number[];
  readonly citations: readonly string[];
}

const US_11_GHZ_CHANNEL_WIDTH_AUTHORIZATION: RegulatoryChannelWidthAuthorization = Object.freeze({
  regionCode: "US",
  authority: "FCC",
  bandLabel: "11 GHz (10.7–11.7 GHz)",
  frequencyRange: Object.freeze({
    minimumHz: 10_700_000_000,
    maximumHz: 11_700_000_000,
  }),
  authorizedChannelWidthsHz: Object.freeze([
    1_250_000, 2_500_000, 3_750_000, 5_000_000, 10_000_000, 30_000_000, 40_000_000, 80_000_000,
  ]),
  citations: Object.freeze([
    "47 CFR § 101.109(c) (eCFR retrieved 2026-08-25)",
    "47 CFR § 101.147(o) (eCFR retrieved 2026-08-25)",
  ]),
});

/** Band-level legal channel plans, independent of any vendor's hardware capabilities. */
export const REGULATORY_CHANNEL_WIDTH_AUTHORIZATIONS: readonly RegulatoryChannelWidthAuthorization[] =
  Object.freeze([US_11_GHZ_CHANNEL_WIDTH_AUTHORIZATION]);

export function findRegulatoryChannelWidthAuthorization(
  regionCode: RegionCode,
  centerFrequencyHz: number,
): RegulatoryChannelWidthAuthorization | undefined {
  return REGULATORY_CHANNEL_WIDTH_AUTHORIZATIONS.find(
    (authorization) =>
      authorization.regionCode === regionCode &&
      centerFrequencyHz >= authorization.frequencyRange.minimumHz &&
      centerFrequencyHz <= authorization.frequencyRange.maximumHz,
  );
}

function formatCitations(citations: readonly string[]): string {
  const rules = citations.map((citation) => citation.replace(/ \(eCFR[^)]*\)$/u, ""));
  if (rules.length < 2) return rules.join("");
  return `${rules.slice(0, -1).join(", ")} and ${rules.at(-1)}`;
}

function formatAuthorizedWidths(widthsHz: readonly number[]): string {
  const widthsMHz = widthsHz.map((widthHz) => widthHz / 1_000_000);
  if (widthsMHz.length < 2) return widthsMHz.map(String).join("");
  return `${widthsMHz.slice(0, -1).join(", ")}, and ${widthsMHz.at(-1)}`;
}

/**
 * Reports a legal-plan mismatch without rejecting the hardware width. Waivers and special
 * authorizations can exist, so consumers must keep this diagnostic advisory.
 */
export function channelWidthAuthorizationWarnings(input: {
  readonly regionCode: RegionCode;
  readonly centerFrequencyHz: number;
  readonly channelWidthHz: number;
}): readonly CatalogDiagnostic[] {
  const authorization = findRegulatoryChannelWidthAuthorization(
    input.regionCode,
    input.centerFrequencyHz,
  );
  if (
    authorization === undefined ||
    authorization.authorizedChannelWidthsHz.includes(input.channelWidthHz)
  )
    return [];

  return [
    {
      severity: "warning",
      code: "CHANNEL_WIDTH_NOT_AUTHORIZED",
      field: "channelWidthHz",
      message: `${input.channelWidthHz / 1_000_000} MHz is not ${authorization.authority}-authorized in the ${authorization.regionCode} ${authorization.bandLabel} band. The authorized channel widths are ${formatAuthorizedWidths(authorization.authorizedChannelWidthsHz)} MHz under ${formatCitations(authorization.citations)}. You can still save it for a waiver or special authorization.`,
    },
  ];
}
