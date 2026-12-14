import type { ProjectState } from "@ayrical-rf/project-core";

export type ExportSecurityProfile = "customer" | "internal";
export type ExportValidationMode = "strict" | "best-effort";

export interface ExportLimits {
  maxSites: number;
  maxLinks: number;
  maxTextCharacters: number;
  maxOutputBytes: number;
}

export interface ProjectExportOptions {
  /** Customer-safe unless a trusted caller deliberately opts into internal metadata. */
  securityProfile?: ExportSecurityProfile;
  /** Strict by default. Best-effort must be selected explicitly and reports every omission. */
  validationMode?: ExportValidationMode;
  limits?: Partial<ExportLimits>;
}

export interface ExportWarning {
  code:
    | "invalid-site-location"
    | "duplicate-site-id"
    | "duplicate-link-id"
    | "invalid-link-data"
    | "link-endpoint-missing"
    | "link-endpoint-location-invalid"
    | "lpp-export-minimal-vendor-fields"
    | "lpp-export-unresolved-link-inputs"
    | "text-truncated";
  message: string;
  entityType: "project" | "site" | "rfLink";
  /** Present only for internal exports. */
  entityId?: string;
}

export interface ExportArtifact {
  content: string;
  fileExtension: ".kml" | ".geojson";
  mediaType: "application/vnd.google-earth.kml+xml" | "application/geo+json";
  securityProfile: ExportSecurityProfile;
  includedSites: number;
  includedLinks: number;
  warnings: ExportWarning[];
}

export interface BinaryExportArtifact {
  content: Uint8Array;
  fileExtension: ".lpp";
  mediaType: "application/vnd.linkplanner.project";
  securityProfile: ExportSecurityProfile;
  includedSites: number;
  includedLinks: number;
  warnings: ExportWarning[];
}

export interface ValidatedExportInput {
  state: ProjectState;
  profile: ExportSecurityProfile;
  validationMode: ExportValidationMode;
  limits: ExportLimits;
}

export class ExportLimitError extends Error {
  readonly code = "export-limit-exceeded";

  constructor(message: string) {
    super(message);
    this.name = "ExportLimitError";
  }
}
