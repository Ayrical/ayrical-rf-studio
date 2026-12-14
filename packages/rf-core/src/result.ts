import type {
  CalculationDescriptor,
  CalculationResult,
  CalculationWarning,
  DataProvenance,
} from "./types.js";
import { deduplicateProvenance } from "./validation.js";

export function calculationResult<T>(
  value: T,
  calculation: CalculationDescriptor,
  provenance: readonly DataProvenance[] | undefined,
  warnings: readonly CalculationWarning[] = [],
): CalculationResult<T> {
  return {
    value,
    calculation,
    provenance: deduplicateProvenance(provenance),
    warnings: [...warnings],
  };
}

export function missingProvenanceWarning(
  provenance: readonly DataProvenance[] | undefined,
): readonly CalculationWarning[] {
  return provenance === undefined || provenance.length === 0
    ? [
        {
          code: "MISSING_PROVENANCE",
          severity: "info",
          message: "No source provenance was supplied for this calculation.",
          field: "provenance",
        },
      ]
    : [];
}
