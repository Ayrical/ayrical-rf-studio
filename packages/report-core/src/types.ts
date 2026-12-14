import type {
  BomLookup,
  BomNecessity,
  BomUnresolved,
  CatalogRecordPin,
  OrderableCategory,
} from "@ayrical-rf/catalog-core";
import type { LifecycleState } from "@ayrical-rf/project-core";

export const REPORT_SCHEMA_VERSION = 2 as const;
export type ReportSecurityProfile = "customer" | "internal";

export interface ReportOptions {
  /** Customer-safe unless a trusted caller deliberately opts into internal metadata. */
  securityProfile?: ReportSecurityProfile;
  /** When supplied, resolve configured equipment into procurement-ready orderable lines. */
  catalogLookup?: BomLookup;
}

export interface ReportContext {
  projectId: string;
  projectName: string;
  projectLifecycleState: LifecycleState;
  projectSchemaVersion: number;
  generatedAt: string;
  generator: "rfstudio-report-core@0.1.0";
  notice: string;
}

export interface ReportWarning {
  code: string;
  message: string;
  entityId?: string;
}

export interface BomLine {
  equipmentId: string;
  manufacturer: string;
  model: string;
  kind: string;
  catalogRevision: string;
  catalogStatus: string;
  quantity: number;
  deviceIds: string[];
  siteIds: string[];
}

export interface ProcurementLine {
  partNumber: string;
  description: string;
  category: OrderableCategory;
  necessity: BomNecessity;
  quantity: number;
  reasons: string[];
  deviceIds: string[];
  siteIds: string[];
  linkIds: string[];
  rulePins: CatalogRecordPin[];
  orderableItemPins: CatalogRecordPin[];
}

export interface ProcurementUnresolvedEntry extends BomUnresolved {
  deviceIds: string[];
  siteIds: string[];
  linkIds: string[];
}

export interface BomReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  reportType: "bill-of-materials";
  securityProfile: ReportSecurityProfile;
  context: ReportContext;
  lines: BomLine[];
  procurementLines: ProcurementLine[];
  procurementUnresolved: ProcurementUnresolvedEntry[];
  unassignedDevices: Array<{ deviceId: string; name: string; siteId: string }>;
  warnings: ReportWarning[];
}

export interface LicensedLinkWorksheet {
  linkId: string;
  linkName: string;
  state: LifecycleState;
  endpointA: FilingEndpoint;
  endpointB: FilingEndpoint;
  /** Absent when the link records the value as unresolved; it then appears in missingInputs. */
  frequencyMHz?: number;
  channelWidthMHz?: number;
  polarization?: string;
  txPowerDbm?: number;
  missingInputs: string[];
}

export interface FilingEndpoint {
  siteId: string;
  siteName?: string;
  latitude?: number;
  longitude?: number;
  antennaHeightM?: number;
  groundElevationM?: number;
  radioEquipment?: string;
  antennaEquipment?: string;
}

export interface LicensingWorksheetReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  reportType: "licensing-worksheet";
  securityProfile: ReportSecurityProfile;
  context: ReportContext;
  jurisdiction: "US";
  links: LicensedLinkWorksheet[];
  warnings: ReportWarning[];
}

export interface AcceptanceTestItem {
  id: string;
  label: string;
  expected?: string;
  measured?: string;
  result: "not-tested" | "pass" | "fail" | "not-applicable";
}

export interface RfEvidenceModelIdentity {
  id: string;
  version: string;
  implementation: string;
}

export interface RfCalculationEvidenceRow {
  calculationId: string;
  designId: string;
  status: "blocked" | "complete" | "partial" | "failed" | "stale";
  model: RfEvidenceModelIdentity;
  calculatedAt?: string;
  missingInputCount: number;
  provenanceMethod: string;
  stalenessReason?: string;
  failure?: { code: string; message?: string };
  warnings?: string[];
  provenance?: { method: string; actorId: string; recordedAt: string };
}

export interface LinkAcceptanceSheet {
  linkId: string;
  linkName: string;
  endpointNames: [string, string];
  tests: AcceptanceTestItem[];
  rfEvidence: RfCalculationEvidenceRow[];
}

export interface AcceptanceTestReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  reportType: "acceptance-test-package";
  securityProfile: ReportSecurityProfile;
  context: ReportContext;
  links: LinkAcceptanceSheet[];
  warnings: ReportWarning[];
}

export interface LinkCapacityInput {
  linkId: string;
  engineeredCapacityMbps: number;
  requiredCapacityMbps: number;
  observedPeakMbps?: number;
  source: string;
  confidence?: number;
}

export interface LinkCapacityLine extends LinkCapacityInput {
  linkName: string;
  utilizationPercent: number;
  headroomMbps: number;
  status: "ok" | "warning" | "over-capacity";
  rfEvidence: RfCalculationEvidenceRow[];
}

export interface CapacityReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  reportType: "capacity";
  securityProfile: ReportSecurityProfile;
  context: ReportContext;
  links: LinkCapacityLine[];
  unmodeledLinkIds: string[];
  warnings: ReportWarning[];
}
