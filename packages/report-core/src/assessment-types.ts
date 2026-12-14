import type { CatalogRecordPin, SourceReference } from "@ayrical-rf/catalog-core";
import type { RfCalculationRecord } from "@ayrical-rf/project-core";
import type { BomReport, ReportContext, ReportOptions, ReportSecurityProfile } from "./types.js";

export interface PtpAssessmentOptions extends ReportOptions {
  sourceRevision: number;
  calculationCommitOrder: ReadonlyMap<string, number>;
  linkId?: string;
}
export interface AssessmentMetric {
  label: string;
  value: number;
  unit: "dB" | "dBm" | "%";
}
export interface AssessmentEvidence {
  calculationId: string;
  designId: string;
  designRevision: number;
  model: RfCalculationRecord["model"];
  status: RfCalculationRecord["status"] | "contradictory";
  inputChecksum: string;
  dependencyFingerprint: string;
  metrics: AssessmentMetric[];
  assumptions: Record<string, number | string | boolean>;
  missingInputs: string[];
  limitations: string[];
  references: Array<{
    kind: string;
    checksum?: string;
    coverage?: string;
    source?: string;
    uri?: string;
  }>;
  provenance?: RfCalculationRecord["provenance"];
  warningCount: number;
  warnings?: string[];
}
export interface AssessmentAction {
  priority: "resolve-evidence" | "complete-design" | "external-review";
  code: string;
  message: string;
  linkId?: string;
}
export interface PtpAssessmentLink {
  linkId: string;
  scenarioId: string;
  name: string;
  endpoints: [string, string];
  frequencyMHz?: number;
  channelWidthMHz?: number;
  evidence: AssessmentEvidence[];
  equipmentIds: string[];
  gaps: AssessmentAction[];
}
export interface AssessmentCatalogSource {
  pin: CatalogRecordPin;
  resolved: boolean;
  sources: Array<
    Pick<
      SourceReference,
      "type" | "documentRevision" | "checksumSha256" | "redistributionRight"
    > & { title?: string; uri?: string }
  >;
}
export interface PtpAssessmentReport {
  schemaVersion: 2;
  reportType: "ptp-assessment";
  securityProfile: ReportSecurityProfile;
  context: ReportContext;
  sourceRevision: number;
  stateChecksum: string;
  scope: "selected-link" | "scoped-project";
  scenarios: Array<{ id: string; name: string }>;
  links: PtpAssessmentLink[];
  excludedNonPtpLinkCount: number;
  bom: BomReport;
  catalogSources: AssessmentCatalogSource[];
  actions: AssessmentAction[];
  limitations: string[];
}
