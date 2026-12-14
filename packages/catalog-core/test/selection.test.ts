import { describe, expect, it } from "vitest";
import type {
  ProductRecord,
  RadioPerformanceProfileRecord,
  RadioSelectionLookup,
  RegulatoryVariantRecord,
} from "../src/index.js";
import { CATALOG_SCHEMA_VERSION, selectRadios } from "../src/index.js";

const provenance = [{ id: "source", type: "datasheet" as const, title: "Source" }];

function product(id: string, model = id, lifecycle: ProductRecord["lifecycle"] = "published") {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "product" as const,
    id,
    lifecycle,
    revision: 1,
    provenance,
    manufacturerId: `manufacturer-${id}`,
    model,
    productType: "radio" as const,
  };
}

function variant(
  productId: string,
  minimumHz = 5_000_000_000,
  maximumHz = 6_000_000_000,
): RegulatoryVariantRecord {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "regulatory-variant",
    id: `variant-${productId}`,
    lifecycle: "published",
    revision: 1,
    provenance,
    productId,
    regionCode: "US",
    certifications: [
      {
        authority: "FCC",
        authorizationType: "certification",
        rulePart: "15E",
      },
    ],
    authorizedFrequencyRanges: [{ minimumHz, maximumHz }],
  };
}

function profile(
  productId: string,
  rows: RadioPerformanceProfileRecord["performanceTable"],
): RadioPerformanceProfileRecord {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "radio-performance-profile",
    id: `profile-${productId}`,
    lifecycle: "published",
    revision: 1,
    provenance,
    productId,
    name: productId,
    frequencyRanges: [{ minimumHz: 5_000_000_000, maximumHz: 6_000_000_000 }],
    performanceTable: rows,
  };
}

function lookup(
  products: readonly ProductRecord[],
  variants: readonly RegulatoryVariantRecord[],
  profiles: readonly RadioPerformanceProfileRecord[],
): RadioSelectionLookup {
  return {
    products: () => products,
    regulatoryVariantsForProduct: (productId) =>
      variants.filter((candidate) => candidate.productId === productId),
    performanceProfilesForProduct: (productId) =>
      profiles.filter((candidate) => candidate.productId === productId),
  };
}

describe("radio selection", () => {
  it("excludes a product without evidence of authorization in the requested region", () => {
    // Offering an unauthorized radio is the failure this mandatory regulatory gate prevents.
    const result = selectRadios({ regionCode: "US" }, lookup([product("radio")], [], []));
    expect(result.candidates).toEqual([]);
    expect(result.excluded[0]?.reasons[0]).toContain("region US");
  });

  it("names the available ranges when the requested frequency is unauthorized", () => {
    // A useful exclusion must let the planner distinguish a bad frequency from missing evidence.
    const result = selectRadios(
      { regionCode: "US", centerFrequencyHz: 7_000_000_000 },
      lookup([product("radio")], [variant("radio")], []),
    );
    expect(result.excluded[0]?.reasons[0]).toContain("5000000000-6000000000 Hz");
  });

  it("requires an exact channel width instead of silently snapping to a nearby mode", () => {
    // Near-width vendor rows do not prove performance at the path's actual channel width.
    const result = selectRadios(
      { regionCode: "US", channelWidthHz: 40_000_000 },
      lookup(
        [product("radio")],
        [variant("radio")],
        [
          profile("radio", [
            {
              channelWidthHz: 39_999_999,
              modulation: "MCS-1",
              receiverSensitivityDbm: -80,
              capacityMbps: 100,
            },
          ]),
        ],
      ),
    );
    expect(result.excluded[0]?.reasons[0]).toContain("exactly matches");
  });

  it("keeps unpublished capacity visible but ranks a stated capacity above it", () => {
    // Missing vendor capacity must be neither fabricated as passing nor hidden as nonexistent.
    const products = [product("unknown"), product("known")];
    const result = selectRadios(
      { regionCode: "US", minimumCapacityMbps: 50 },
      lookup(
        products,
        products.map(({ id }) => variant(id)),
        [
          profile("unknown", [
            { channelWidthHz: 20_000_000, modulation: "MCS-1", receiverSensitivityDbm: -90 },
          ]),
          profile("known", [
            {
              channelWidthHz: 20_000_000,
              modulation: "MCS-1",
              receiverSensitivityDbm: -70,
              capacityMbps: 75,
            },
          ]),
        ],
      ),
    );
    expect(result.candidates.map(({ model }) => model)).toEqual(["known", "unknown"]);
    expect(result.candidates[1]).toMatchObject({ capacityKnown: false });
    expect(result.candidates[1]?.warnings.join(" ")).toContain("unverified");
  });

  it("surfaces a draft record with a lifecycle warning instead of hiding it", () => {
    // Draft catalog coverage is decision-relevant even though its review status limits confidence.
    const result = selectRadios(
      { regionCode: "US" },
      lookup([product("draft-radio", "Draft Radio", "draft")], [variant("draft-radio")], []),
    );
    expect(result.candidates[0]?.model).toBe("Draft Radio");
    expect(result.candidates[0]?.warnings.join(" ")).toContain("lifecycle draft");
  });

  it("classifies the shipped compact FCC rule-part notation without guessing unknown parts", () => {
    // Licensing filters must understand the bundle's 15E notation or reject authorized radios.
    const result = selectRadios(
      { regionCode: "US", licensing: "unlicensed" },
      lookup([product("radio")], [variant("radio")], []),
    );
    expect(result.candidates).toHaveLength(1);
  });

  it("returns byte-identical output when lookup iteration order changes", () => {
    // Stable output keeps agent prompts, caches, and reviewed decisions reproducible.
    const products = [product("b", "Same"), product("a", "Same")];
    const variants = products.map(({ id }) => variant(id));
    const profiles = products.map(({ id }) =>
      profile(id, [
        {
          channelWidthHz: 20_000_000,
          modulation: "MCS-1",
          receiverSensitivityDbm: -80,
          capacityMbps: 100,
        },
      ]),
    );
    const criteria = { regionCode: "US" as const };
    const forward = selectRadios(criteria, lookup(products, variants, profiles));
    const shuffled = selectRadios(
      criteria,
      lookup(products.toReversed(), variants.toReversed(), profiles.toReversed()),
    );
    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(forward));
  });
});
