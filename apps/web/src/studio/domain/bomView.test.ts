import type { BomLookup } from "@ayrical-rf/catalog-core";
import { createSyntheticBomLookup } from "@ayrical-rf/catalog-data";
import { describe, expect, it } from "vitest";
import { bomProjectState, DEMO_5_PRODUCT_ID, INTEGRATED_1_PLUS_0 } from "../test/bomFixtures";
import {
  buildBomView,
  catalogAntennaOptions,
  catalogBomRuleCount,
  formatFrequency,
  frequencyEntryValue,
  frequencyToHz,
  parseFrequencyToHz,
  preferredFrequencyUnit,
  presentUnresolved,
} from "./bomView";

const GENERATED_AT = "2026-08-21T12:00:00.000Z";

describe("frequency unit boundary", () => {
  /**
   * The catalog pins frequencies in canonical hertz and the planner reads gigahertz.
   * If the conversion drifts by even one hertz, the stored value stops matching the
   * catalog's authorized range boundaries and a later `gte`/`lte` BOM predicate can
   * flip — so a value the engineer typed and re-read as identical would resolve to a
   * different kit. The round trip has to be exact, not approximately right.
   */
  it("round-trips 11 GHz through canonical hertz without drift", () => {
    const parsed = parseFrequencyToHz("11", "GHz");
    expect(parsed).toEqual({ ok: true, hz: 11_000_000_000, explicitUnit: false });
    if (!parsed.ok) throw new Error("unreachable");
    expect(preferredFrequencyUnit(parsed.hz)).toBe("GHz");
    expect(frequencyEntryValue(parsed.hz, "GHz")).toBe("11");
    expect(formatFrequency(parsed.hz)).toBe("11 GHz");
  });

  /**
   * 11.2 * 1e9 is 11200000000.000002 in binary floating point. A fractional hertz in a
   * stored catalog value is nonsense that would survive into an exported BOM and into
   * a licensing worksheet, so the single conversion point rounds.
   */
  it("stores a fractional gigahertz entry as whole hertz", () => {
    expect(frequencyToHz(11.2, "GHz")).toBe(11_200_000_000);
    expect(frequencyEntryValue(11_200_000_000, "GHz")).toBe("11.2");
  });

  /**
   * A 5.8 GHz value divided back out lands on 5.800000000000001. Showing that to an
   * engineer invites them to "correct" a value that was already exact.
   */
  it("re-displays a stored 5.8 GHz value as the number that was typed", () => {
    expect(frequencyEntryValue(5_800_000_000, "GHz")).toBe("5.8");
    expect(formatFrequency(40_000_000)).toBe("40 MHz");
  });

  /**
   * The unit selector states the unit of a BARE number. A typed suffix is the engineer
   * telling us the unit directly, and honouring the selector instead would multiply
   * "5800 MHz" by a thousand and silently move the link into a band it is not
   * authorized for.
   */
  it("honours a typed unit suffix over the unit selector", () => {
    expect(parseFrequencyToHz("5800 MHz", "GHz")).toEqual({
      ok: true,
      hz: 5_800_000_000,
      explicitUnit: true,
    });
    expect(parseFrequencyToHz("11GHz", "MHz")).toEqual({
      ok: true,
      hz: 11_000_000_000,
      explicitUnit: true,
    });
  });

  it("refuses text that is not a frequency rather than coercing it to a number", () => {
    expect(parseFrequencyToHz("", "GHz")).toEqual({ ok: false });
    expect(parseFrequencyToHz("eleven", "GHz")).toEqual({ ok: false });
    expect(parseFrequencyToHz("11 dBm", "GHz")).toEqual({ ok: false });
  });
});

describe("catalog choices offered to the planner", () => {
  /**
   * The form only offers antenna records the loaded catalog actually holds. Free-text
   * entry here would let a planner record a part number nobody can verify, which ADR
   * 0005 rates as worse than recording nothing.
   */
  it("offers only catalog antennas for the pinned product", () => {
    const options = catalogAntennaOptions(DEMO_5_PRODUCT_ID);
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((option) => option.id.startsWith("orderable-item:ex-5-"))).toBe(true);
    expect(catalogAntennaOptions("product:not-in-catalog")).toEqual([]);
  });

  it("reports how many rules a product ships so an empty BOM is predictable", () => {
    expect(catalogBomRuleCount(DEMO_5_PRODUCT_ID)).toBe(2);
    expect(catalogBomRuleCount("product:not-in-catalog")).toBe(0);
  });
});

describe("resolved bill of materials", () => {
  it("resolves a configured 1+0 integrated link into synthetic part numbers", () => {
    const view = buildBomView(bomProjectState(INTEGRATED_1_PLUS_0), GENERATED_AT);
    const parts = Object.fromEntries(view.rows.map((row) => [row.partNumber, row.quantity]));

    // Both ends share the binding, and the rule's items are per-end, so each part is
    // ordered twice. A quantity of one here would under-order the link by half.
    expect(parts).toEqual({ "EX-5-I": 2, "EX-POWER": 2 });
    expect(view.rows.every((row) => row.reasons.length > 0)).toBe(true);
  });

  it("marks every line built on an unreviewed catalog record", () => {
    const view = buildBomView(bomProjectState(INTEGRATED_1_PLUS_0), GENERATED_AT);
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.draftRowCount).toBe(view.rows.length);
    expect(view.rows.every((row) => row.draft)).toBe(true);
  });

  /**
   * A rule whose clause cannot be evaluated is a hole in the planner's input, not an
   * absence of requirement. Dropping it would present a half-configured link as a
   * complete bill of materials.
   */
  it("reports the field a half-configured record still needs", () => {
    const view = buildBomView(
      bomProjectState({ productId: DEMO_5_PRODUCT_ID, topology: "1+0" }),
      GENERATED_AT,
    );
    const missing = view.unresolved.filter((entry) => entry.code === "BOM_FIELD_MISSING");
    expect(missing.map((entry) => entry.field)).toContain("antennaSelection");
    expect(view.rows).toEqual([]);
  });

  /**
   * A rule that requires an item the catalog does not hold must surface as a named
   * gap. Substituting the nearest available part number is the one failure mode ADR
   * 0005 calls worse than shipping nothing.
   */
  it("keeps a rule with a missing orderable item as an unresolved gap", () => {
    // The shipped bundle deliberately has no dangling item references, so the only way
    // to reach the resolver's refusal path is a catalog that holds the rules but not
    // the items they name.
    const shipped = createSyntheticBomLookup();
    const emptyItems: BomLookup = {
      orderableItem: () => undefined,
      bomRulesForProduct: (productId) => shipped.bomRulesForProduct(productId),
    };
    const view = buildBomView(bomProjectState(INTEGRATED_1_PLUS_0), GENERATED_AT, emptyItems);

    expect(view.rows).toEqual([]);
    const [firstGap] = view.unresolved.filter((entry) => entry.code === "BOM_ITEM_MISSING");
    if (!firstGap) throw new Error("the resolver dropped a rule it could not satisfy");
    expect(presentUnresolved(firstGap).tone).toBe("gap");
  });

  /**
   * Equipment with no configuration is a normal state, not an error, and the planner
   * needs to be told which record to open. Reporting only a count would leave them
   * hunting through the equipment catalog.
   */
  it("names equipment that pins a product but records no configuration", () => {
    const view = buildBomView(bomProjectState(), GENERATED_AT);
    expect(view.rows).toEqual([]);
    expect(view.configuredEquipment).toEqual([]);
    expect(view.unconfiguredEquipment).toEqual([
      {
        id: "equipment:demo-5",
        displayName: "Demo 5 backhaul radio",
        productId: DEMO_5_PRODUCT_ID,
      },
    ]);
  });
});

describe("unsourced requirement presentation", () => {
  it("says the manufacturer publishes no number and that the order is incomplete without it", () => {
    const presented = presentUnresolved({
      code: "BOM_REQUIREMENT_UNSOURCED",
      message: "Alignment kit: required to align the antennas.",
      ruleId: "bom-rule:demo-11-xpic",
      rulePin: {
        schemaVersion: "1.0.0",
        recordType: "bom-rule",
        recordId: "bom-rule:demo-11-xpic",
        revision: 1,
      },
      description: "Alignment kit",
      deviceIds: [],
      siteIds: [],
      linkIds: [],
    });
    expect(presented.tone).toBe("gap");
    expect(presented.title).toBe("Required part has no published number");
    expect(presented.guidance).toContain("Alignment kit");
    expect(presented.guidance).toContain("publishes no orderable part number");
    expect(presented.guidance).toContain("incomplete");
  });
});
