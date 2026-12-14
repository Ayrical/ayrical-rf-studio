import { describe, expect, it } from "vitest";
import type {
  BomLookup,
  BomPredicate,
  BomRuleRecord,
  EquipmentConfiguration,
  OrderableItemRecord,
} from "../src/index.js";
import {
  CATALOG_SCHEMA_VERSION,
  evaluateBomPredicate,
  resolveBom,
  validateCatalogRecord,
} from "../src/index.js";

const provenance = [{ id: "source", type: "datasheet" as const, title: "Source" }];

function item(
  id: string,
  partNumber: string,
  lifecycle: OrderableItemRecord["lifecycle"] = "published",
): OrderableItemRecord {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "orderable-item",
    id,
    lifecycle,
    revision: 1,
    provenance,
    manufacturerId: "manufacturer",
    partNumber,
    description: `${partNumber} description`,
    category: "radio",
  };
}

function rule(
  id: string,
  when: readonly BomPredicate[],
  orderableItemId = "item-a",
  quantity = 2,
): BomRuleRecord {
  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    recordType: "bom-rule",
    id,
    lifecycle: "draft",
    revision: 1,
    provenance,
    productId: "product",
    name: id,
    when,
    items: [
      {
        orderableItemId,
        quantity,
        quantityBasis: "per-end",
        necessity: "required",
        reason: "Required by the selected configuration.",
      },
    ],
  };
}

function lookup(rules: readonly BomRuleRecord[], items: readonly OrderableItemRecord[]): BomLookup {
  return {
    bomRulesForProduct: () => rules,
    orderableItem: (id) => items.find((candidate) => candidate.id === id),
  };
}

describe("BOM predicates", () => {
  const configuration: EquipmentConfiguration = {
    productId: "product",
    topology: "2+0-xpic",
    channelWidthHz: 40,
  };

  it.each([
    [{ field: "topology", operator: "eq", value: "2+0-xpic" }, true],
    [{ field: "topology", operator: "neq", value: "1+0" }, true],
    [{ field: "topology", operator: "in", value: ["1+0", "2+0-xpic"] }, true],
    [{ field: "topology", operator: "in", value: ["1+0", "2+0"] }, false],
    [{ field: "channelWidthHz", operator: "gte", value: 40 }, true],
    [{ field: "channelWidthHz", operator: "lte", value: 40 }, true],
    [{ field: "antennaRecordId", operator: "present" }, false],
    [{ field: "antennaRecordId", operator: "absent" }, true],
  ] satisfies ReadonlyArray<
    readonly [BomPredicate, boolean]
  >)("keeps %s semantics small and predictable", (predicate, expected) => {
    expect(evaluateBomPredicate(predicate, configuration)).toBe(expected);
  });
});

describe("BOM resolution", () => {
  it("surfaces a required item with no published part number without fabricating a line", () => {
    const unsourcedRule: BomRuleRecord = {
      ...rule("flange-adapter", [], "unused"),
      items: [],
      unsourcedRequirements: [
        {
          description: "CPR90G to UBR100 flange adapter",
          reason: "The manufacturer requires the adapter but publishes no part number.",
        },
      ],
    };
    const result = resolveBom({ productId: "product" }, lookup([unsourcedRule], []));

    expect(result.lines).toEqual([]);
    expect(result.unresolved).toEqual([
      expect.objectContaining({
        code: "BOM_REQUIREMENT_UNSOURCED",
        ruleId: "flange-adapter",
        description: "CPR90G to UBR100 flange adapter",
      }),
    ]);
  });
  it("matches an empty baseline rule and preserves its unmultiplied quantity", () => {
    const result = resolveBom(
      { productId: "product", topology: "2+0" },
      lookup([rule("baseline", [], "item-a", 3)], [item("item-a", "PN-A")]),
    );
    expect(result.matchedRuleIds).toEqual(["baseline"]);
    expect(result.lines[0]?.quantity).toBe(3);
  });

  it("stays silent about inputs of rules the chosen configuration already excluded", () => {
    // A connectorized-only rule must not report its own inputs as missing when the planner
    // chose an integrated radio. Reporting them would bury the configuration gaps that
    // genuinely block procurement under warnings about equipment nobody is buying.
    const rules = [
      rule("connectorized-mount", [
        { field: "antennaSelection", operator: "eq", value: "external" },
        { field: "mountingOption", operator: "eq", value: "pole" },
      ]),
    ];
    const result = resolveBom(
      { productId: "product", antennaSelection: "integrated" },
      lookup(rules, [item("item-a", "PN-A")]),
    );
    expect(result.matchedRuleIds).toEqual([]);
    expect(result.unresolved).toEqual([]);
  });

  it("reports a missing input when it is the only thing blocking an otherwise matching rule", () => {
    // Here the planner did choose a connectorized radio, so the absent mounting option is a
    // real hole: the rule would have contributed parts if the configuration were complete.
    const rules = [
      rule("connectorized-mount", [
        { field: "antennaSelection", operator: "eq", value: "external" },
        { field: "mountingOption", operator: "eq", value: "pole" },
      ]),
    ];
    const result = resolveBom(
      { productId: "product", antennaSelection: "external" },
      lookup(rules, [item("item-a", "PN-A")]),
    );
    expect(result.matchedRuleIds).toEqual([]);
    expect(result.unresolved).toEqual([
      {
        code: "BOM_FIELD_MISSING",
        message:
          "Configuration field mountingOption is required to evaluate rule connectorized-mount.",
        ruleId: "connectorized-mount",
        rulePin: {
          schemaVersion: CATALOG_SCHEMA_VERSION,
          recordType: "bom-rule",
          recordId: "connectorized-mount",
          revision: 1,
        },
        field: "mountingOption",
      },
    ]);
  });

  it("surfaces incomplete comparison inputs without treating present or absent as errors", () => {
    const rules = [
      rule("comparison", [{ field: "topology", operator: "eq", value: "1+0" }]),
      rule("present", [{ field: "topology", operator: "present" }]),
      rule("absent", [{ field: "topology", operator: "absent" }]),
    ];
    const result = resolveBom({ productId: "product" }, lookup(rules, [item("item-a", "PN-A")]));
    expect(result.unresolved).toEqual([
      expect.objectContaining({
        code: "BOM_FIELD_MISSING",
        ruleId: "comparison",
        field: "topology",
      }),
    ]);
    expect(result.matchedRuleIds).toEqual(["absent"]);
  });

  it("never invents a missing part and warns while retaining an unpublished exact part", () => {
    const result = resolveBom(
      { productId: "product" },
      lookup(
        [rule("missing", [], "missing-item"), rule("unpublished", [], "draft-item")],
        [item("draft-item", "PN-DRAFT", "draft")],
      ),
    );
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]?.partNumber).toBe("PN-DRAFT");
    expect(result.unresolved.map(({ code }) => code)).toEqual([
      "BOM_ITEM_MISSING",
      "BOM_ITEM_UNPUBLISHED",
    ]);
  });

  it("retains one traceable line per matching rule when rules emit the same item", () => {
    const result = resolveBom(
      { productId: "product" },
      lookup([rule("rule-b", []), rule("rule-a", [])], [item("item-a", "PN-A")]),
    );
    expect(result.lines.map(({ rulePin }) => rulePin.recordId)).toEqual(["rule-a", "rule-b"]);
  });

  it("is byte-stable when lookup inputs arrive shuffled", () => {
    const rules = [rule("rule-b", [], "item-b"), rule("rule-a", [], "item-a")];
    const items = [item("item-b", "PN-B"), item("item-a", "PN-A")];
    const forward = resolveBom({ productId: "product" }, lookup(rules, items));
    const shuffled = resolveBom(
      { productId: "product" },
      lookup([...rules].reverse(), [...items].reverse()),
    );
    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(forward));
  });
});

describe("BOM rule validation", () => {
  it("rejects blank unsourced requirements because an unidentifiable procurement gap is useless", () => {
    const invalid = {
      ...rule("invalid", []),
      unsourcedRequirements: [{ description: " ", reason: "" }],
    };
    expect(validateCatalogRecord(invalid).diagnostics).toContainEqual(
      expect.objectContaining({ code: "BOM_UNSOURCED_REQUIREMENT_INVALID" }),
    );
  });
  it("rejects unknown fields because never-matching rules would otherwise fail invisibly", () => {
    const invalid = rule("invalid", [
      { field: "vendorMagic" as BomPredicate["field"], operator: "eq", value: "x" },
    ]);
    expect(validateCatalogRecord(invalid).diagnostics).toContainEqual(
      expect.objectContaining({ code: "CATALOG_BOM_UNKNOWN_FIELD" }),
    );
  });

  it("rejects numeric comparison against topology using the declared field type map", () => {
    const invalid = rule("invalid", [{ field: "topology", operator: "gte", value: 1 }]);
    expect(validateCatalogRecord(invalid).diagnostics).toContainEqual(
      expect.objectContaining({ code: "CATALOG_BOM_VALUE_TYPE_INVALID" }),
    );
  });
});
