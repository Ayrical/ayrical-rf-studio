/** A geographic position on the WGS 84 latitude/longitude grid. */
export interface GeographicCoordinate {
  readonly latitudeDegrees: number;
  readonly longitudeDegrees: number;
}

export type ProvenanceSourceType =
  | "catalog"
  | "derived"
  | "import"
  | "manual"
  | "measurement"
  | "remote-dataset";

/** Describes where calculation input data came from. No field is populated implicitly. */
export interface DataProvenance {
  readonly sourceId: string;
  readonly sourceType: ProvenanceSourceType;
  readonly name: string;
  readonly version?: string;
  readonly uri?: string;
  readonly retrievedAt?: string;
  readonly license?: string;
  readonly checksum?: string;
  readonly resolutionMeters?: number;
  readonly notes?: string;
}

export type WarningSeverity = "info" | "warning";

export interface CalculationWarning {
  readonly code: string;
  readonly severity: WarningSeverity;
  readonly message: string;
  readonly field?: string;
}

export interface CalculationDescriptor {
  readonly id: string;
  readonly version: string;
  readonly assumptions: readonly string[];
}

/** Common envelope used to make results reproducible and auditable. */
export interface CalculationResult<T> {
  readonly value: T;
  readonly calculation: CalculationDescriptor;
  readonly provenance: readonly DataProvenance[];
  readonly warnings: readonly CalculationWarning[];
}

export interface ValidationIssue {
  readonly field: string;
  readonly code: string;
  readonly message: string;
  readonly value?: unknown;
}

export class RfValidationError extends Error {
  readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    super(issues.map((issue) => `${issue.field}: ${issue.message}`).join("; "));
    this.name = "RfValidationError";
    this.issues = Object.freeze([...issues]);
  }
}
