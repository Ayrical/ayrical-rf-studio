export const CATALOG_SCHEMA_VERSION = "1.0.0" as const;
export type CatalogSchemaVersion = typeof CATALOG_SCHEMA_VERSION;

export type CatalogLifecycle = "draft" | "validated" | "reviewed" | "published" | "superseded";
export type CatalogRecordType =
  | "antenna"
  | "bom-rule"
  | "firmware-variant"
  | "manufacturer"
  | "orderable-item"
  | "product"
  | "radio-performance-profile"
  | "regulatory-variant";

export type SourceReferenceType =
  | "datasheet"
  | "manufacturer-documentation"
  | "measurement"
  | "placeholder"
  | "regulatory-filing"
  | "user-provided";

export interface SourceReference {
  readonly id: string;
  readonly type: SourceReferenceType;
  readonly title: string;
  readonly documentRevision?: string;
  readonly pageOrSection?: string;
  readonly uri?: string;
  readonly accessedAt?: string;
  readonly checksumSha256?: string;
  readonly notes?: string;
  /** Records known source terms for publication review; this is not a rights determination. */
  readonly redistributionRight?: "allowed" | "restricted" | "forbidden" | "unreviewed";
}

export interface LifecycleEvent {
  readonly from: CatalogLifecycle;
  readonly to: CatalogLifecycle;
  readonly actorId: string;
  readonly occurredAt: string;
  readonly reason: string;
}

export interface CatalogRecordBase {
  readonly schemaVersion: CatalogSchemaVersion;
  readonly recordType: CatalogRecordType;
  readonly id: string;
  readonly lifecycle: CatalogLifecycle;
  readonly revision: number;
  readonly provenance: readonly SourceReference[];
  readonly lifecycleHistory?: readonly LifecycleEvent[];
  readonly supersededById?: string;
}

export interface ManufacturerRecord extends CatalogRecordBase {
  readonly recordType: "manufacturer";
  readonly name: string;
  readonly website?: string;
}

export type ProductType = "antenna" | "radio" | "router" | "other";

export interface ProductRecord extends CatalogRecordBase {
  readonly recordType: "product";
  readonly manufacturerId: string;
  readonly model: string;
  readonly productType: ProductType;
  readonly description?: string;
}

export interface FirmwareVariantRecord extends CatalogRecordBase {
  readonly recordType: "firmware-variant";
  readonly productId: string;
  readonly version: string;
  readonly notes?: string;
}

export interface FrequencyRange {
  readonly minimumHz: number;
  readonly maximumHz: number;
}

export type RegionCode = "US";
export type RegulatoryAuthority = "FCC";
export type RegulatoryAuthorizationType = "certification" | "suppliers-declaration-of-conformity";

export interface RegulatoryCertification {
  readonly authority: RegulatoryAuthority;
  readonly authorizationType: RegulatoryAuthorizationType;
  /**
   * Optional because FCC Part 101 transmitters may use a Supplier's Declaration of Conformity
   * under 47 CFR § 101.139(a), which has no FCC identifier. Certified equipment requires one.
   */
  readonly identifier?: string;
  readonly rulePart: string;
  readonly grantee?: string;
  readonly equipmentClass?: string;
}

export interface RegulatoryVariantRecord extends CatalogRecordBase {
  readonly recordType: "regulatory-variant";
  readonly productId: string;
  readonly regionCode: RegionCode;
  readonly certifications: readonly RegulatoryCertification[];
  readonly authorizedFrequencyRanges: readonly FrequencyRange[];
  readonly maximumConductedPowerDbm?: number;
  readonly maximumEirpDbm?: number;
  readonly conditions?: readonly string[];
}

export type OrderableCategory =
  | "radio"
  | "antenna"
  | "license"
  | "power"
  | "mount"
  | "cable"
  | "surge"
  | "accessory"
  | "support";

export interface OrderableItemRecord extends CatalogRecordBase {
  readonly recordType: "orderable-item";
  readonly manufacturerId: string;
  readonly partNumber: string;
  readonly description: string;
  readonly category: OrderableCategory;
  readonly productId?: string;
  readonly regionCode?: RegionCode;
}

export type LinkTopology = "1+0" | "1+1-hsb" | "2+0" | "2+0-xpic" | "mesh";
export type AntennaSelectionKind = "integrated" | "external";

/** Resolution input. Unknown keys are rejected so they cannot silently change a BOM through defaults. */
export interface EquipmentConfiguration {
  readonly productId: string;
  readonly regulatoryVariantId?: string;
  readonly centerFrequencyHz?: number;
  readonly channelWidthHz?: number;
  readonly topology?: LinkTopology;
  readonly antennaSelection?: AntennaSelectionKind;
  readonly antennaRecordId?: string;
  readonly powerOption?: string;
  readonly mountingOption?: string;
  readonly capacityLicenseMbps?: number;
}

export type BomPredicateOperator = "eq" | "neq" | "in" | "gte" | "lte" | "present" | "absent";
export type BomConfigurationField = keyof EquipmentConfiguration;

export interface BomPredicate {
  readonly field: BomConfigurationField;
  readonly operator: BomPredicateOperator;
  readonly value?: string | number | boolean | readonly (string | number | boolean)[];
}

export type BomNecessity = "required" | "recommended" | "optional" | "spare";
export type BomQuantityBasis = "per-end" | "per-link" | "fixed";

export interface BomRuleItem {
  readonly orderableItemId: string;
  readonly quantity: number;
  readonly quantityBasis: BomQuantityBasis;
  readonly necessity: BomNecessity;
  readonly reason: string;
}

export interface BomRuleRecord extends CatalogRecordBase {
  readonly recordType: "bom-rule";
  readonly productId: string;
  readonly name: string;
  /** All clauses must hold. Express disjunction as separate rules. */
  readonly when: readonly BomPredicate[];
  readonly items: readonly BomRuleItem[];
  readonly unsourcedRequirements?: readonly {
    readonly description: string;
    readonly reason: string;
  }[];
}

export interface RadioPerformanceRow {
  readonly channelWidthHz: number;
  readonly modulation: string;
  readonly receiverSensitivityDbm: number;
  /**
   * Absent when the manufacturer publishes no capacity for this mode. Consumers must report
   * capacity as unverified rather than deriving a figure the vendor never stated.
   */
  readonly capacityMbps?: number;
  readonly transmitPowerDbm?: number;
  readonly centerFrequencyHz?: number;
}

export interface RadioPerformanceProfileRecord extends CatalogRecordBase {
  readonly recordType: "radio-performance-profile";
  readonly productId: string;
  readonly firmwareVariantId?: string;
  readonly name: string;
  readonly frequencyRanges: readonly FrequencyRange[];
  readonly performanceTable: readonly RadioPerformanceRow[];
}

export type PatternCut = "azimuth" | "elevation";

export interface AntennaPatternPoint {
  readonly cut: PatternCut;
  /** Normalized to [0, 360). */
  readonly angleDegrees: number;
  /** Gain relative to the peak of this cut; normally 0 dB at the peak and negative elsewhere. */
  readonly relativeGainDb: number;
}

export interface AntennaRecord extends CatalogRecordBase {
  readonly recordType: "antenna";
  readonly manufacturerId: string;
  readonly productId?: string;
  readonly model: string;
  readonly frequencyRanges: readonly FrequencyRange[];
  readonly peakGainDbi: number;
  readonly horizontalBeamwidthDegrees?: number;
  readonly verticalBeamwidthDegrees?: number;
  /**
   * Absent when the manufacturer publishes no numeric radiation pattern. Consumers must treat
   * discrimination as unknown rather than substituting an omnidirectional or synthetic pattern.
   */
  readonly patternPoints?: readonly AntennaPatternPoint[];
}

export type CatalogRecord =
  | AntennaRecord
  | BomRuleRecord
  | FirmwareVariantRecord
  | ManufacturerRecord
  | OrderableItemRecord
  | ProductRecord
  | RadioPerformanceProfileRecord
  | RegulatoryVariantRecord;

/**
 * Immutable identity for the exact catalog revision used by a project.
 *
 * Pins deliberately contain no copied specifications. Consumers must resolve the pin against a
 * catalog bundle and decide explicitly what to do when that revision is unavailable.
 */
export interface CatalogRecordPin {
  readonly schemaVersion: CatalogSchemaVersion;
  readonly recordType: CatalogRecordType;
  readonly recordId: string;
  readonly revision: number;
}

export type CatalogDiagnosticSeverity = "error" | "warning";

export interface CatalogDiagnostic {
  readonly severity: CatalogDiagnosticSeverity;
  readonly code: string;
  readonly message: string;
  readonly field?: string;
  readonly row?: number;
}

export interface CatalogValidationResult {
  readonly valid: boolean;
  readonly diagnostics: readonly CatalogDiagnostic[];
}

export interface CatalogBundle {
  readonly schemaVersion: CatalogSchemaVersion;
  readonly exportVersion: "1.0.0";
  readonly records: readonly CatalogRecord[];
}

export interface CatalogImportResult {
  readonly accepted: boolean;
  readonly records: readonly CatalogRecord[];
  readonly diagnostics: readonly CatalogDiagnostic[];
}

export type CatalogUsageConfidence = "low" | "provisional" | "obsolete";

export interface CatalogUsageWarning {
  readonly severity: "warning";
  readonly code: "CATALOG_USAGE_DRAFT" | "CATALOG_USAGE_SUPERSEDED" | "CATALOG_USAGE_VALIDATED";
  readonly message: string;
  readonly recordId: string;
  readonly recordType: CatalogRecordType;
  readonly lifecycle: "draft" | "superseded" | "validated";
  readonly confidence: CatalogUsageConfidence;
}
