import { pinCatalogRecord } from "./registry.js";
import type {
  CatalogRecordPin,
  LinkTopology,
  ProductRecord,
  RadioPerformanceProfileRecord,
  RadioPerformanceRow,
  RegionCode,
  RegulatoryVariantRecord,
} from "./types.js";

export interface RadioSelectionCriteria {
  readonly regionCode: RegionCode;
  readonly centerFrequencyHz?: number;
  readonly channelWidthHz?: number;
  readonly minimumCapacityMbps?: number;
  readonly topology?: LinkTopology;
  readonly licensing?: "licensed" | "unlicensed" | "any";
}

export interface RadioSelectionLookup {
  products(): readonly ProductRecord[];
  regulatoryVariantsForProduct(productId: string): readonly RegulatoryVariantRecord[];
  performanceProfilesForProduct(productId: string): readonly RadioPerformanceProfileRecord[];
}

export interface RadioCandidate {
  readonly productPin: CatalogRecordPin;
  readonly manufacturerId: string;
  readonly model: string;
  readonly regulatoryVariantPin?: CatalogRecordPin;
  /** Highest-capacity row satisfying the criteria; absent when no row qualifies. */
  readonly bestRow?: RadioPerformanceRow;
  /** False when the manufacturer publishes no capacity for the qualifying rows. */
  readonly capacityKnown: boolean;
  readonly warnings: readonly string[];
}

export interface RadioExclusion {
  readonly productPin: CatalogRecordPin;
  readonly model: string;
  readonly reasons: readonly string[];
}

export interface RadioSelection {
  readonly candidates: readonly RadioCandidate[];
  readonly excluded: readonly RadioExclusion[];
}

function lifecycleWarning(kind: string, id: string, lifecycle: string): string | undefined {
  if (lifecycle === "published") return undefined;
  return `${kind} ${id} has lifecycle ${lifecycle}.`;
}

function formatRanges(variant: RegulatoryVariantRecord): string {
  return variant.authorizedFrequencyRanges
    .map(({ minimumHz, maximumHz }) => `${minimumHz}-${maximumHz} Hz`)
    .sort((left, right) => left.localeCompare(right))
    .join(", ");
}

type Licensing = "licensed" | "unlicensed" | "unknown";

function variantLicensing(variant: RegulatoryVariantRecord): ReadonlySet<Licensing> {
  const licensing = new Set<Licensing>();
  for (const { rulePart } of variant.certifications) {
    const normalized = rulePart
      .trim()
      .toLowerCase()
      .replace(/^47\s+cfr\s+/u, "");
    const part = normalized.replace(/^part\s*/u, "");
    if (/^101(?:\b|\.)/u.test(part)) licensing.add("licensed");
    else if (/^15(?:[a-z]|\b|\.)/u.test(part)) licensing.add("unlicensed");
    else licensing.add("unknown");
  }
  if (licensing.size === 0) licensing.add("unknown");
  return licensing;
}

function compareRows(left: RadioPerformanceRow, right: RadioPerformanceRow): number {
  const leftCapacity = left.capacityMbps;
  const rightCapacity = right.capacityMbps;
  if (leftCapacity !== undefined && rightCapacity === undefined) return -1;
  if (leftCapacity === undefined && rightCapacity !== undefined) return 1;
  if (leftCapacity !== undefined && rightCapacity !== undefined && leftCapacity !== rightCapacity)
    return rightCapacity - leftCapacity;
  return (
    left.receiverSensitivityDbm - right.receiverSensitivityDbm ||
    left.modulation.localeCompare(right.modulation) ||
    left.channelWidthHz - right.channelWidthHz ||
    (left.centerFrequencyHz ?? 0) - (right.centerFrequencyHz ?? 0)
  );
}

/**
 * Selects radios using only facts exposed by RadioSelectionLookup.
 *
 * `topology` is intentionally not filtered: the specified lookup has no BOM-rule access, so this
 * function cannot prove topology support and must not invent it.
 */
export function selectRadios(
  criteria: RadioSelectionCriteria,
  lookup: RadioSelectionLookup,
): RadioSelection {
  const candidates: RadioCandidate[] = [];
  const excluded: RadioExclusion[] = [];
  const products = lookup
    .products()
    .filter(({ productType }) => productType === "radio")
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id));

  for (const product of products) {
    const productPin = pinCatalogRecord(product);
    const regionVariants = lookup
      .regulatoryVariantsForProduct(product.id)
      .filter(
        (variant) => variant.productId === product.id && variant.regionCode === criteria.regionCode,
      )
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id));
    if (regionVariants.length === 0) {
      excluded.push({
        productPin,
        model: product.model,
        reasons: [`No regulatory variant is available for region ${criteria.regionCode}.`],
      });
      continue;
    }

    const frequencyVariants = regionVariants.filter(
      (variant) =>
        criteria.centerFrequencyHz === undefined ||
        variant.authorizedFrequencyRanges.some(
          ({ minimumHz, maximumHz }) =>
            criteria.centerFrequencyHz !== undefined &&
            criteria.centerFrequencyHz >= minimumHz &&
            criteria.centerFrequencyHz <= maximumHz,
        ),
    );
    if (frequencyVariants.length === 0) {
      const ranges = regionVariants.map(formatRanges).filter(Boolean).sort().join("; ") || "none";
      excluded.push({
        productPin,
        model: product.model,
        reasons: [
          `Frequency ${criteria.centerFrequencyHz} Hz is outside the authorized ranges: ${ranges}.`,
        ],
      });
      continue;
    }

    const requestedLicensing = criteria.licensing ?? "any";
    const licensingVariants = frequencyVariants.filter((variant) => {
      if (requestedLicensing === "any") return true;
      const licensing = variantLicensing(variant);
      return licensing.has(requestedLicensing) || licensing.has("unknown");
    });
    if (licensingVariants.length === 0) {
      excluded.push({
        productPin,
        model: product.model,
        reasons: [`No ${requestedLicensing} regulatory variant satisfies the requested criteria.`],
      });
      continue;
    }
    const variant = licensingVariants[0];
    if (!variant) continue;

    const profiles = lookup
      .performanceProfilesForProduct(product.id)
      .filter((profile) => profile.productId === product.id)
      .slice()
      .sort((left, right) => left.id.localeCompare(right.id));
    const rowsMatchingOtherCriteria = profiles
      .flatMap((profile) => profile.performanceTable.map((row) => ({ profile, row })))
      .filter(
        ({ row }) =>
          criteria.channelWidthHz === undefined || row.channelWidthHz === criteria.channelWidthHz,
      );
    if (criteria.channelWidthHz !== undefined && rowsMatchingOtherCriteria.length === 0) {
      excluded.push({
        productPin,
        model: product.model,
        reasons: [
          `No performance row exactly matches channel width ${criteria.channelWidthHz} Hz.`,
        ],
      });
      continue;
    }

    const qualifyingRows = rowsMatchingOtherCriteria.filter(
      ({ row }) =>
        criteria.minimumCapacityMbps === undefined ||
        row.capacityMbps === undefined ||
        row.capacityMbps >= criteria.minimumCapacityMbps,
    );
    if (criteria.minimumCapacityMbps !== undefined && qualifyingRows.length === 0) {
      excluded.push({
        productPin,
        model: product.model,
        reasons: [
          `No published performance row meets minimum capacity ${criteria.minimumCapacityMbps} Mbps.`,
        ],
      });
      continue;
    }

    const sortedRows = qualifyingRows
      .map(({ row }) => row)
      .slice()
      .sort(compareRows);
    const bestRow = sortedRows[0];
    const capacityKnown = bestRow?.capacityMbps !== undefined;
    const warnings = [
      lifecycleWarning("Product", product.id, product.lifecycle),
      lifecycleWarning("Regulatory variant", variant.id, variant.lifecycle),
      ...profiles.map((profile) =>
        lifecycleWarning("Performance profile", profile.id, profile.lifecycle),
      ),
    ].filter((warning): warning is string => warning !== undefined);
    const licensing = variantLicensing(variant);
    if (requestedLicensing !== "any" && licensing.has("unknown"))
      warnings.push(
        `Regulatory variant ${variant.id} has an unknown licensing classification; it was not excluded.`,
      );
    if (!capacityKnown)
      warnings.push(
        criteria.minimumCapacityMbps === undefined
          ? "Manufacturer-published capacity is unavailable."
          : `Capacity against the ${criteria.minimumCapacityMbps} Mbps minimum is unverified because the manufacturer publishes no capacity for the qualifying rows.`,
      );

    candidates.push({
      productPin,
      manufacturerId: product.manufacturerId,
      model: product.model,
      regulatoryVariantPin: pinCatalogRecord(variant),
      ...(bestRow === undefined ? {} : { bestRow }),
      capacityKnown,
      warnings: [...new Set(warnings)].sort((left, right) => left.localeCompare(right)),
    });
  }

  candidates.sort((left, right) => {
    if (left.capacityKnown !== right.capacityKnown) return left.capacityKnown ? -1 : 1;
    const leftCapacity = left.bestRow?.capacityMbps;
    const rightCapacity = right.bestRow?.capacityMbps;
    if (leftCapacity !== undefined && rightCapacity !== undefined && leftCapacity !== rightCapacity)
      return rightCapacity - leftCapacity;
    return (
      (left.bestRow?.receiverSensitivityDbm ?? Number.POSITIVE_INFINITY) -
        (right.bestRow?.receiverSensitivityDbm ?? Number.POSITIVE_INFINITY) ||
      left.manufacturerId.localeCompare(right.manufacturerId) ||
      left.model.localeCompare(right.model) ||
      left.productPin.recordId.localeCompare(right.productPin.recordId)
    );
  });
  excluded.sort(
    (left, right) =>
      left.model.localeCompare(right.model) ||
      left.productPin.recordId.localeCompare(right.productPin.recordId),
  );
  return { candidates, excluded };
}
