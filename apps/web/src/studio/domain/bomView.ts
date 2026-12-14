import type {
  BomLookup,
  EquipmentConfiguration,
  OrderableItemRecord,
  ProductRecord,
} from "@ayrical-rf/catalog-core";
import { createSyntheticBomLookup, SYNTHETIC_BUNDLE } from "@ayrical-rf/catalog-data";
import type { ProjectState } from "@ayrical-rf/project-core";
import {
  type BomReport,
  generateBomReport,
  type ProcurementLine,
  type ProcurementUnresolvedEntry,
  type ReportWarning,
} from "@ayrical-rf/report-core";

// --- Frequency units --------------------------------------------------------

export type FrequencyUnit = "GHz" | "MHz";

const HZ_PER_UNIT: Record<FrequencyUnit, number> = {
  GHz: 1_000_000_000,
  MHz: 1_000_000,
};

export const FREQUENCY_UNITS: readonly FrequencyUnit[] = ["GHz", "MHz"];

/**
 * Canonical Hz for a value typed in `unit`. `Math.round` is load-bearing: binary
 * floating point makes `11.2 * 1e9` land on 11200000000.000002, and a catalog
 * frequency is a whole number of hertz. Rounding at the single conversion point
 * keeps the stored value exact instead of leaking a fractional hertz into a pin.
 */
export function frequencyToHz(value: number, unit: FrequencyUnit): number {
  return Math.round(value * HZ_PER_UNIT[unit]);
}

/** The unit a stored Hz value reads most naturally in — GHz once it reaches 1 GHz. */
export function preferredFrequencyUnit(hz: number): FrequencyUnit {
  return Math.abs(hz) >= HZ_PER_UNIT.GHz ? "GHz" : "MHz";
}

/**
 * The raw numeric string to seed an entry field with, in that field's own unit, so a
 * stored Hz value round-trips through display and back unchanged. `toPrecision`
 * discards the binary-division residue (5.8e9 / 1e9 = 5.800000000000001) that would
 * otherwise show an engineer a frequency they never typed.
 */
export function frequencyEntryValue(hz: number | undefined, unit: FrequencyUnit): string {
  if (hz === undefined) return "";
  return String(Number((hz / HZ_PER_UNIT[unit]).toPrecision(12)));
}

/** Read-only display of a stored Hz value, unit included. Never shows bare hertz. */
export function formatFrequency(hz: number): string {
  const unit = preferredFrequencyUnit(hz);
  return `${frequencyEntryValue(hz, unit)} ${unit}`;
}

export type ParsedFrequency =
  | { readonly ok: true; readonly hz: number; readonly explicitUnit: boolean }
  | { readonly ok: false };

const FREQUENCY_PATTERN = /^(\d*\.?\d+)\s*(ghz|mhz|hz)?$/i;
const SUFFIX_TO_UNIT: Record<string, FrequencyUnit | "Hz"> = {
  ghz: "GHz",
  mhz: "MHz",
  hz: "Hz",
};

/**
 * Parse a user-entered frequency into canonical Hz. A bare number is read in the
 * field's selected `unit`; an explicit suffix wins over the selector, because
 * someone who types "5800 MHz" into a GHz field has told us the unit and we must
 * not silently multiply it by a thousand.
 */
export function parseFrequencyToHz(raw: string, unit: FrequencyUnit): ParsedFrequency {
  const match = raw.trim().match(FREQUENCY_PATTERN);
  if (!match?.[1]) return { ok: false };
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return { ok: false };
  const suffix = match[2]?.toLowerCase();
  const explicit = suffix ? SUFFIX_TO_UNIT[suffix] : undefined;
  if (explicit === "Hz") return { ok: true, hz: Math.round(value), explicitUnit: true };
  return {
    ok: true,
    hz: frequencyToHz(value, explicit ?? unit),
    explicitUnit: explicit !== undefined,
  };
}

// --- Catalog choices offered by the synthetic catalog ---------------------

export interface CatalogOption {
  readonly id: string;
  readonly label: string;
}

export interface CatalogProductOption extends CatalogOption {
  /** Rules this product ships. Zero means a configuration resolves to nothing. */
  readonly bomRuleCount: number;
}

function productRecords(): ProductRecord[] {
  return SYNTHETIC_BUNDLE.records.filter((record) => record.recordType === "product");
}

export function catalogProductOptions(): CatalogProductOption[] {
  const rules = SYNTHETIC_BUNDLE.records.filter((record) => record.recordType === "bom-rule");
  return productRecords()
    .map((product) => ({
      id: product.id,
      label: product.model,
      bomRuleCount: rules.filter((rule) => rule.productId === product.id).length,
    }))
    .sort((left, right) => left.label.localeCompare(right.label, "en"));
}

export function catalogProductLabel(productId: string): string | undefined {
  return productRecords().find((product) => product.id === productId)?.model;
}

/** How many BOM rules the loaded catalog holds for a product id, catalogued or not. */
export function catalogBomRuleCount(productId: string): number {
  return SYNTHETIC_BUNDLE.records.filter(
    (record) => record.recordType === "bom-rule" && record.productId === productId,
  ).length;
}

export function catalogRegulatoryVariantOptions(productId: string): CatalogOption[] {
  return SYNTHETIC_BUNDLE.records
    .filter((record) => record.recordType === "regulatory-variant")
    .filter((record) => record.productId === productId)
    .map((record) => {
      const certification = record.certifications[0];
      const authority = certification ? `${certification.authority} ${certification.rulePart}` : "";
      return {
        id: record.id,
        label: `Synthetic · ${record.regionCode}${authority ? ` · ${authority}` : ""}`,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label, "en"));
}

export function catalogAntennaOptions(productId: string): CatalogOption[] {
  return SYNTHETIC_BUNDLE.records
    .filter(
      (record): record is OrderableItemRecord =>
        record.recordType === "orderable-item" && record.category === "antenna",
    )
    .filter((record) => record.productId === productId)
    .map((record) => ({ id: record.id, label: `${record.partNumber} — ${record.description}` }))
    .sort((left, right) => left.label.localeCompare(right.label, "en"));
}

/** The bundle a resolved line can be traced back to; shown wherever a BOM is shown. */
export const CATALOG_BUNDLE_LABEL = "Synthetic";

// --- The resolved procurement document --------------------------------------

export interface ProcurementRow extends ProcurementLine {
  readonly draft: boolean;
}

export interface UnconfiguredEquipment {
  readonly id: string;
  readonly displayName: string;
  readonly productId: string;
}

export interface ConfiguredEquipment {
  readonly id: string;
  readonly displayName: string;
  readonly configuration: EquipmentConfiguration;
}

export interface BomView {
  readonly report: BomReport;
  readonly rows: ProcurementRow[];
  readonly unresolved: readonly ProcurementUnresolvedEntry[];
  readonly warnings: readonly ReportWarning[];
  /** Lines built on at least one unreviewed catalog record. */
  readonly draftRowCount: number;
  /** Equipment that pins a product but records no configuration, so resolves to nothing. */
  readonly unconfiguredEquipment: UnconfiguredEquipment[];
  /** What the document was resolved FROM, so a reader can check the inputs, not just the output. */
  readonly configuredEquipment: ConfiguredEquipment[];
}

/**
 * `lookup` is a parameter, not a constant, for the same reason report-core takes one:
 * the catalog is data. It also makes the resolver's refusal path reachable in a test —
 * the shipped bundle deliberately has no dangling item references, so a bundle that is
 * MISSING an item a rule requires is the only way to exercise the state the UI must
 * render honestly.
 */
export function buildBomView(
  state: ProjectState,
  generatedAt: string,
  lookup: BomLookup = createSyntheticBomLookup(),
): BomView {
  const report = generateBomReport(state, generatedAt, {
    securityProfile: "internal",
    catalogLookup: lookup,
  });
  const rows = report.procurementLines.map<ProcurementRow>((line) => ({
    ...line,
    draft: line.orderableItemPins.some(
      (pin) => lookup.orderableItem(pin.recordId)?.lifecycle !== "published",
    ),
  }));
  const unconfiguredEquipment = state.equipment
    .filter(
      (record) => record.catalogPin.recordType === "product" && record.configuration === undefined,
    )
    .map((record) => ({
      id: record.id,
      displayName: record.displayName,
      productId: record.catalogPin.recordId,
    }));
  return {
    report,
    rows,
    unresolved: report.procurementUnresolved,
    warnings: report.warnings,
    draftRowCount: rows.filter((row) => row.draft).length,
    unconfiguredEquipment,
    configuredEquipment: state.equipment.flatMap((record) =>
      record.configuration === undefined
        ? []
        : [
            {
              id: record.id,
              displayName: record.displayName,
              configuration: record.configuration,
            },
          ],
    ),
  };
}

// --- Unresolved-entry vocabulary ---------------------------------------------

export type UnresolvedTone = "gap" | "unreviewed" | "incomplete";

export interface UnresolvedPresentation {
  readonly tone: UnresolvedTone;
  readonly title: string;
  /** What the planner should understand, and what to do next. */
  readonly guidance: string;
}

/**
 * Copy for each resolver outcome. `BOM_ITEM_MISSING` is deliberately NOT phrased as
 * an error: the resolver refused to substitute a near-match part number, which is
 * the behaviour ADR 0005 asks for ("a wrong part number is worse than a missing
 * one"). Rendering it as a failure would train planners to treat a correct refusal
 * as noise.
 */
export function presentUnresolved(entry: ProcurementUnresolvedEntry): UnresolvedPresentation {
  switch (entry.code) {
    case "BOM_ITEM_MISSING":
      return {
        tone: "gap",
        title: "Part number withheld",
        guidance:
          "A matched rule requires an item the loaded catalog does not hold. Ayrical RF Studio leaves the gap rather than substituting a near-match part number. Add the exact item to the catalog, or source this line outside Ayrical RF Studio.",
      };
    case "BOM_ITEM_UNPUBLISHED":
      return {
        tone: "unreviewed",
        title: "Unreviewed catalog record",
        guidance:
          "This catalog item is a draft. The built-in catalog contains only fictional parts.",
      };
    case "BOM_REQUIREMENT_UNSOURCED":
      return {
        tone: "gap",
        title: "Required part has no published number",
        guidance: entry.description
          ? `${entry.description}. The manufacturer states this is required but publishes no orderable part number, so Ayrical RF Studio cannot name one. Source it through the vendor before ordering — the rest of this list is incomplete without it.`
          : "The manufacturer states this is required but publishes no orderable part number. Source it through the vendor before ordering.",
      };
    case "BOM_FIELD_MISSING":
      return {
        tone: "incomplete",
        title: "Configuration incomplete",
        guidance: entry.field
          ? `Set ${configurationFieldLabel(entry.field)} on the equipment configuration so this rule can be evaluated.`
          : "Complete the equipment configuration so this rule can be evaluated.",
      };
  }
}

const CONFIGURATION_FIELD_LABELS: Record<string, string> = {
  productId: "Catalog product",
  regulatoryVariantId: "Regulatory variant",
  centerFrequencyHz: "Centre frequency",
  channelWidthHz: "Channel width",
  topology: "Topology",
  antennaSelection: "Antenna",
  antennaRecordId: "Antenna record",
  powerOption: "Power option",
  mountingOption: "Mounting option",
  capacityLicenseMbps: "Capacity licence",
};

export function configurationFieldLabel(field: string): string {
  return CONFIGURATION_FIELD_LABELS[field] ?? field;
}
