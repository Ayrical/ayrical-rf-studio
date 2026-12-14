import type { DataProvenance, ValidationIssue } from "./types.js";
import { RfValidationError } from "./types.js";

export class ValidationCollector {
  readonly #issues: ValidationIssue[] = [];

  finite(field: string, value: number): void {
    if (!Number.isFinite(value)) {
      this.#issues.push({
        field,
        code: "NOT_FINITE",
        message: "must be a finite number",
        value,
      });
    }
  }

  greaterThan(field: string, value: number, lowerBound: number): void {
    this.finite(field, value);
    if (Number.isFinite(value) && value <= lowerBound) {
      this.#issues.push({
        field,
        code: "OUT_OF_RANGE",
        message: `must be greater than ${lowerBound}`,
        value,
      });
    }
  }

  atLeast(field: string, value: number, lowerBound: number): void {
    this.finite(field, value);
    if (Number.isFinite(value) && value < lowerBound) {
      this.#issues.push({
        field,
        code: "OUT_OF_RANGE",
        message: `must be at least ${lowerBound}`,
        value,
      });
    }
  }

  range(field: string, value: number, minimum: number, maximum: number): void {
    this.finite(field, value);
    if (Number.isFinite(value) && (value < minimum || value > maximum)) {
      this.#issues.push({
        field,
        code: "OUT_OF_RANGE",
        message: `must be between ${minimum} and ${maximum}, inclusive`,
        value,
      });
    }
  }

  add(issue: ValidationIssue): void {
    this.#issues.push(issue);
  }

  throwIfAny(): void {
    if (this.#issues.length > 0) {
      throw new RfValidationError(this.#issues);
    }
  }
}

export function validateProvenance(
  provenance: readonly DataProvenance[] | undefined,
  collector: ValidationCollector,
): void {
  if (provenance === undefined) return;

  provenance.forEach((source, index) => {
    if (source.sourceId.trim().length === 0) {
      collector.add({
        field: `provenance[${index}].sourceId`,
        code: "REQUIRED",
        message: "must not be empty",
      });
    }
    if (source.name.trim().length === 0) {
      collector.add({
        field: `provenance[${index}].name`,
        code: "REQUIRED",
        message: "must not be empty",
      });
    }
    if (source.resolutionMeters !== undefined) {
      collector.greaterThan(`provenance[${index}].resolutionMeters`, source.resolutionMeters, 0);
    }
    if (source.retrievedAt !== undefined && Number.isNaN(Date.parse(source.retrievedAt))) {
      collector.add({
        field: `provenance[${index}].retrievedAt`,
        code: "INVALID_DATE",
        message: "must be an ISO 8601 date or date-time",
        value: source.retrievedAt,
      });
    }
  });
}

export function deduplicateProvenance(
  sources: readonly DataProvenance[] | undefined,
): readonly DataProvenance[] {
  if (sources === undefined) return [];
  const seen = new Set<string>();
  const result: DataProvenance[] = [];
  for (const source of sources) {
    const key = JSON.stringify([
      source.sourceType,
      source.sourceId,
      source.version ?? null,
      source.checksum ?? null,
    ]);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(source);
    }
  }
  return result;
}
