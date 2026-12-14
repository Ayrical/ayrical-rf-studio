import type {
  BomLookup,
  BomRuleItem,
  CatalogBundle,
  OrderableCategory,
  OrderableItemRecord,
} from "@ayrical-rf/catalog-core";

const draft = {
  schemaVersion: "1.0.0",
  lifecycle: "draft",
  revision: 1,
  provenance: [
    {
      id: "source:synthetic",
      type: "placeholder",
      title: "Fictional equipment for Ayrical RF Studio examples",
      redistributionRight: "allowed",
    },
  ],
} as const;

const manufacturerId = "manufacturer:example-radio";
const band5 = [{ minimumHz: 5_700_000_000, maximumHz: 5_900_000_000 }];
const band11 = [{ minimumHz: 10_700_000_000, maximumHz: 11_700_000_000 }];

function part(
  productId: string,
  partNumber: string,
  category: OrderableCategory,
  description: string,
): OrderableItemRecord {
  return {
    ...draft,
    recordType: "orderable-item",
    id: `orderable-item:${partNumber.toLowerCase()}`,
    manufacturerId,
    productId,
    partNumber,
    description: `Synthetic ${description}`,
    category,
  };
}

const integrated = part("product:demo-5", "EX-5-I", "radio", "Demo 5 integrated radio");
const external = part("product:demo-5", "EX-5-E", "radio", "Demo 5 connectorized radio");
const power = part("product:demo-5", "EX-POWER", "power", "Demo 5 power supply");
const dish5 = part("product:demo-5", "EX-5-DISH", "antenna", "Demo 5 Dish");
const radio11 = part("product:demo-11", "EX-11-E", "radio", "Demo 11 connectorized radio");
const dish11 = part("product:demo-11", "EX-11-DISH", "antenna", "Demo 11 Dish");
const xpic = part("product:demo-11", "EX-XPIC", "license", "Demo 11 XPIC license");

function perEnd(item: OrderableItemRecord, reason: string, quantity = 1): BomRuleItem {
  return {
    orderableItemId: item.id,
    quantity,
    quantityBasis: "per-end",
    necessity: "required",
    reason,
  };
}

export const SYNTHETIC_BUNDLE: CatalogBundle = {
  schemaVersion: "1.0.0",
  exportVersion: "1.0.0",
  records: [
    { ...draft, recordType: "manufacturer", id: manufacturerId, name: "Example Radio" },
    {
      ...draft,
      recordType: "product",
      id: "product:demo-5",
      manufacturerId,
      model: "Demo 5",
      productType: "radio",
      description: "Synthetic 5 GHz radio",
    },
    {
      ...draft,
      recordType: "product",
      id: "product:demo-11",
      manufacturerId,
      model: "Demo 11",
      productType: "radio",
      description: "Synthetic 11 GHz radio",
    },
    {
      ...draft,
      recordType: "antenna",
      id: "antenna:demo-5",
      manufacturerId,
      productId: "product:demo-5",
      model: "Demo 5 Dish",
      frequencyRanges: band5,
      peakGainDbi: 20,
    },
    {
      ...draft,
      recordType: "antenna",
      id: "antenna:demo-11",
      manufacturerId,
      productId: "product:demo-11",
      model: "Demo 11 Dish",
      frequencyRanges: band11,
      peakGainDbi: 30,
    },
    {
      ...draft,
      recordType: "regulatory-variant",
      id: "regulatory-variant:demo-5",
      productId: "product:demo-5",
      regionCode: "US",
      certifications: [
        {
          authority: "FCC",
          authorizationType: "certification",
          identifier: "SYNTHETIC-DEMO-5",
          rulePart: "15",
        },
      ],
      authorizedFrequencyRanges: band5,
      conditions: ["Fictional example for testing only."],
    },
    {
      ...draft,
      recordType: "regulatory-variant",
      id: "regulatory-variant:demo-11",
      productId: "product:demo-11",
      regionCode: "US",
      certifications: [
        {
          authority: "FCC",
          authorizationType: "suppliers-declaration-of-conformity",
          rulePart: "101",
        },
      ],
      authorizedFrequencyRanges: band11,
      conditions: ["Fictional example for testing only."],
    },
    {
      ...draft,
      recordType: "radio-performance-profile",
      id: "radio-performance-profile:demo-5",
      productId: "product:demo-5",
      name: "Synthetic Demo 5 performance",
      frequencyRanges: band5,
      performanceTable: [
        {
          channelWidthHz: 20_000_000,
          modulation: "16QAM",
          receiverSensitivityDbm: -80,
          capacityMbps: 50,
        },
        {
          channelWidthHz: 40_000_000,
          modulation: "16QAM",
          receiverSensitivityDbm: -77,
          capacityMbps: 100,
        },
        {
          channelWidthHz: 80_000_000,
          modulation: "16QAM",
          receiverSensitivityDbm: -74,
          capacityMbps: 200,
        },
      ],
    },
    {
      ...draft,
      recordType: "radio-performance-profile",
      id: "radio-performance-profile:demo-11",
      productId: "product:demo-11",
      name: "Synthetic Demo 11 performance",
      frequencyRanges: band11,
      performanceTable: [
        {
          channelWidthHz: 40_000_000,
          modulation: "64QAM",
          receiverSensitivityDbm: -70,
          capacityMbps: 200,
        },
        {
          channelWidthHz: 80_000_000,
          modulation: "64QAM",
          receiverSensitivityDbm: -67,
          capacityMbps: 400,
        },
        {
          channelWidthHz: 160_000_000,
          modulation: "64QAM",
          receiverSensitivityDbm: -64,
          capacityMbps: 800,
        },
      ],
    },
    integrated,
    external,
    power,
    dish5,
    radio11,
    dish11,
    xpic,
    {
      ...draft,
      recordType: "bom-rule",
      id: "bom-rule:demo-5-integrated",
      productId: "product:demo-5",
      name: "Demo 5 integrated 1+0",
      when: [
        { field: "topology", operator: "eq", value: "1+0" },
        { field: "antennaSelection", operator: "eq", value: "integrated" },
      ],
      items: [
        perEnd(integrated, "Integrated radio at each end"),
        perEnd(power, "Power for each radio"),
      ],
    },
    {
      ...draft,
      recordType: "bom-rule",
      id: "bom-rule:demo-5-external",
      productId: "product:demo-5",
      name: "Demo 5 connectorized 1+0",
      when: [
        { field: "topology", operator: "eq", value: "1+0" },
        { field: "antennaSelection", operator: "eq", value: "external" },
      ],
      items: [
        perEnd(external, "Connectorized radio at each end"),
        perEnd(dish5, "External antenna at each end"),
        perEnd(power, "Power for each radio"),
      ],
      unsourcedRequirements: [
        { description: "Antenna cable", reason: "Cable length depends on mounting distance." },
      ],
    },
    {
      ...draft,
      recordType: "bom-rule",
      id: "bom-rule:demo-11-xpic",
      productId: "product:demo-11",
      name: "Demo 11 external 2+0 XPIC",
      when: [
        { field: "topology", operator: "eq", value: "2+0-xpic" },
        { field: "antennaSelection", operator: "eq", value: "external" },
        { field: "centerFrequencyHz", operator: "gte", value: 10_700_000_000 },
        { field: "centerFrequencyHz", operator: "lte", value: 11_700_000_000 },
      ],
      items: [
        perEnd(radio11, "One radio per polarization", 2),
        perEnd(dish11, "Shared dish at each end"),
        {
          orderableItemId: xpic.id,
          quantity: 1,
          quantityBasis: "per-link",
          necessity: "required",
          reason: "One XPIC license covers both ends",
        },
      ],
      unsourcedRequirements: [
        { description: "Alignment kit", reason: "The kit depends on the mounting hardware." },
      ],
    },
  ],
};

export function createSyntheticBomLookup(): BomLookup {
  const orderableItems = new Map(
    SYNTHETIC_BUNDLE.records
      .filter((record) => record.recordType === "orderable-item")
      .map((record) => [record.id, record]),
  );
  const rules = SYNTHETIC_BUNDLE.records.filter((record) => record.recordType === "bom-rule");

  return {
    orderableItem: (id) => orderableItems.get(id),
    bomRulesForProduct: (productId) => rules.filter((rule) => rule.productId === productId),
  };
}
