import {
  type EquipmentConfiguration,
  exportCatalogJson,
  importCatalogJson,
  resolveBom,
  selectRadios,
} from "@ayrical-rf/catalog-core";
import { describe, expect, it } from "vitest";
import { createSyntheticBomLookup, SYNTHETIC_BUNDLE } from "../src/index.js";

const { records } = SYNTHETIC_BUNDLE;

describe("synthetic catalog", () => {
  it("round-trips the full catalog including references and source labels", () => {
    const imported = importCatalogJson(exportCatalogJson(records));
    expect(imported.diagnostics).toEqual([]);
    expect(imported.accepted).toBe(true);
    expect(imported.records).toHaveLength(records.length);
    expect(imported.records).toEqual(expect.arrayContaining([...records]));
    for (const record of imported.records) {
      expect(record.lifecycle).toBe("draft");
      expect(record.provenance).toMatchObject([
        { type: "placeholder", redistributionRight: "allowed" },
      ]);
    }
  });

  it("ranks both radios by capacity and filters by band and licensing", () => {
    const variants = records.filter((record) => record.recordType === "regulatory-variant");
    const profiles = records.filter((record) => record.recordType === "radio-performance-profile");
    const lookup = {
      products: () => records.filter((record) => record.recordType === "product"),
      regulatoryVariantsForProduct: (id: string) =>
        variants.filter((record) => record.productId === id),
      performanceProfilesForProduct: (id: string) =>
        profiles.filter((record) => record.productId === id),
    };
    const criteria = { regionCode: "US", channelWidthHz: 40_000_000 } as const;
    const selection = selectRadios(criteria, lookup);
    expect(
      selection.candidates.map((candidate) => [candidate.model, candidate.bestRow?.capacityMbps]),
    ).toEqual([
      ["Demo 11", 200],
      ["Demo 5", 100],
    ]);
    const unlicensed = selectRadios({ ...criteria, licensing: "unlicensed" }, lookup);
    expect(unlicensed.candidates.map((candidate) => candidate.model)).toEqual(["Demo 5"]);
    const licensedBand = selectRadios({ ...criteria, centerFrequencyHz: 11_500_000_000 }, lookup);
    expect(licensedBand.candidates.map((candidate) => candidate.model)).toEqual(["Demo 11"]);
  });

  const examples: readonly {
    configuration: EquipmentConfiguration;
    expected: readonly [string, number, string][];
    missing: readonly string[];
  }[] = [
    {
      configuration: {
        productId: "product:demo-5",
        topology: "1+0",
        antennaSelection: "integrated",
      },
      expected: [
        ["EX-5-I", 1, "per-end"],
        ["EX-POWER", 1, "per-end"],
      ],
      missing: [],
    },
    {
      configuration: { productId: "product:demo-5", topology: "1+0", antennaSelection: "external" },
      expected: [
        ["EX-5-DISH", 1, "per-end"],
        ["EX-5-E", 1, "per-end"],
        ["EX-POWER", 1, "per-end"],
      ],
      missing: ["Antenna cable"],
    },
    {
      configuration: {
        productId: "product:demo-11",
        topology: "2+0-xpic",
        antennaSelection: "external",
        centerFrequencyHz: 11_500_000_000,
      },
      expected: [
        ["EX-11-DISH", 1, "per-end"],
        ["EX-11-E", 2, "per-end"],
        ["EX-XPIC", 1, "per-link"],
      ],
      missing: ["Alignment kit"],
    },
  ];

  it.each(
    examples,
  )("resolves $configuration.productId with $configuration.antennaSelection antennas", ({
    configuration,
    expected,
    missing,
  }) => {
    const result = resolveBom(configuration, createSyntheticBomLookup());
    expect(
      result.lines.map(({ partNumber, quantity, quantityBasis }) => [
        partNumber,
        quantity,
        quantityBasis,
      ]),
    ).toEqual(expected);
    expect(result.lines.every((line) => line.description.startsWith("Synthetic "))).toBe(true);
    expect(
      result.unresolved
        .filter((item) => item.code !== "BOM_ITEM_UNPUBLISHED")
        .map((item) => item.description),
    ).toEqual(missing);
  });
});
