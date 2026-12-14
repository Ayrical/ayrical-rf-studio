import type {
  EquipmentConfiguration,
  PatternParseOptions,
  SourceReference,
} from "@ayrical-rf/catalog-core";
import type { ImportFieldMapping, ImportFormat } from "@ayrical-rf/import-core";
import type { ImportApplication } from "@ayrical-rf/import-project";
import type {
  Device,
  EntityType,
  IpAddress,
  JsonValue,
  NamedRevision,
  NetworkInterface,
  OmittedScenarioEvidence,
  RfCalculationRecord,
  RfDesignRecord,
  RfLink,
  RfMissingInput,
  Scenario,
  ScenarioCloneIdMap,
  Site,
  Transaction,
} from "@ayrical-rf/project-core";
import type { LinkCapacityInput } from "@ayrical-rf/report-core";
import type { ConnectionScope } from "./policy.js";
import type { ProjectRepository } from "./repository.js";

export type { ImportApplication } from "@ayrical-rf/import-project";

export const MAX_PACKAGE_INPUT_BYTES = 10 * 1024 * 1024;
export const MAX_EXTERNAL_IMPORT_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_FIELD_LENGTH = 50_000;
export const MAX_CAPACITY_INPUTS = 10_000;
export const MAX_CAPACITY_MBPS = 1_000_000_000;
export const MAX_REPORT_CSV_BYTES = 5 * 1024 * 1024;

export interface WriteEnvelope {
  expected_revision: number;
  idempotency_key: string;
  reason: string;
}

export interface WriteResult {
  transaction: Transaction;
  committed_revision: number;
  current_revision: number;
  idempotent_replay: boolean;
  affected_entity_versions: Array<{
    entity_type: EntityType | "project";
    entity_id: string;
    version: number;
  }>;
  warnings: string[];
  reversal: {
    tool: "revert_transaction";
    arguments: WriteEnvelope & { transaction_id: string };
  };
}

export interface ScenarioCreateInput {
  id: string;
  name: string;
  description?: string | undefined;
}

export interface ScenarioCloneInput {
  sourceScenarioId: string;
  target: ScenarioCreateInput;
}

export interface ScenarioPatchInput {
  name?: string | undefined;
  description?: string | null | undefined;
  state?: Exclude<Scenario["state"], "archived"> | undefined;
}

export interface ScenarioCloneWriteResult extends WriteResult {
  materialized_clone: {
    id_map: ScenarioCloneIdMap;
    omitted_evidence: OmittedScenarioEvidence[];
    inheritance: "none";
  };
}

export interface NamedRevisionInput {
  name: string;
  description?: string | undefined;
  scenarioId?: string | undefined;
}

export interface ScenarioRevisionRestoreInput {
  revision_id: string;
  source_scenario_id?: string | undefined;
  target: ScenarioCreateInput;
}

export interface ScenarioRevisionRestoreWriteResult extends WriteResult {
  restored_from: {
    named_revision: NamedRevision;
    source_scenario_id: string;
    id_map: ScenarioCloneIdMap;
    omitted_evidence: OmittedScenarioEvidence[];
    inheritance: "none";
    head_reset: false;
  };
}

export interface SiteCreateInput {
  id: string;
  scenarioId?: string | undefined;
  name: string;
  location: {
    latitude: number;
    longitude: number;
    altitudeM?: number | undefined;
  };
  structureType?: Site["structureType"] | undefined;
  structureHeightM?: number | undefined;
  groundElevationM?: number | undefined;
  address?: string | undefined;
  notes?: string | undefined;
  tags: string[];
}

export interface SitePatchInput {
  scenarioId?: string | undefined;
  name?: string | undefined;
  location?: SiteCreateInput["location"] | undefined;
  structureType?: Site["structureType"] | null | undefined;
  structureHeightM?: number | null | undefined;
  groundElevationM?: number | null | undefined;
  address?: string | null | undefined;
  notes?: string | null | undefined;
  tags?: string[] | undefined;
}

export interface DeviceCreateInput {
  id: string;
  scenarioId: string;
  siteId: string;
  name: string;
  role: Device["role"];
  equipmentId?: string | undefined;
  serialNumber?: string | undefined;
  assetTag?: string | undefined;
  firmwareVersion?: string | undefined;
  notes?: string | undefined;
}
export interface DevicePatchInput {
  scenarioId?: string | undefined;
  siteId?: string | undefined;
  name?: string | undefined;
  role?: Device["role"] | undefined;
  equipmentId?: string | null | undefined;
  serialNumber?: string | null | undefined;
  assetTag?: string | null | undefined;
  firmwareVersion?: string | null | undefined;
  notes?: string | null | undefined;
}

export interface InterfaceCreateInput {
  id: string;
  deviceId: string;
  name: string;
  kind: NetworkInterface["kind"];
  macAddress?: string | undefined;
  mtu?: number | undefined;
  vlanIds: number[];
}
export interface InterfacePatchInput {
  deviceId?: string | undefined;
  name?: string | undefined;
  kind?: NetworkInterface["kind"] | undefined;
  macAddress?: string | null | undefined;
  mtu?: number | null | undefined;
  vlanIds?: number[] | undefined;
}

export interface IpPrefixCreateInput {
  id: string;
  scenarioId: string;
  cidr: string;
  name?: string | undefined;
  vrf?: string | undefined;
  vlanId?: number | undefined;
}
export interface IpPrefixPatchInput {
  scenarioId?: string | undefined;
  cidr?: string | undefined;
  name?: string | null | undefined;
  vrf?: string | null | undefined;
  vlanId?: number | null | undefined;
}

export interface IpAddressCreateInput {
  id: string;
  address: string;
  interfaceId: string;
  prefixId?: string | undefined;
  role: IpAddress["role"];
}
export interface IpAddressPatchInput {
  address?: string | undefined;
  interfaceId?: string | undefined;
  prefixId?: string | null | undefined;
  role?: IpAddress["role"] | undefined;
}

export interface RfEndpointInput {
  siteId: string;
  deviceId?: string | undefined;
  interfaceId?: string | undefined;
  antennaEquipmentId?: string | undefined;
  antennaHeightM: number;
  azimuthDeg?: number | undefined;
  mechanicalTiltDeg?: number | undefined;
}
export interface RfLinkCreateInput {
  id: string;
  scenarioId: string;
  name: string;
  kind: RfLink["kind"];
  endpointA: RfEndpointInput;
  endpointB: RfEndpointInput;
  frequencyMHz: number;
  channelWidthMHz: number;
  txPowerDbm?: number | undefined;
  polarization?: RfLink["polarization"] | undefined;
  targetAvailabilityPercent?: number | undefined;
  state: RfLink["state"];
}
export interface RfLinkPatchInput {
  scenarioId?: string | undefined;
  name?: string | undefined;
  kind?: RfLink["kind"] | undefined;
  endpointA?: RfEndpointInput | undefined;
  endpointB?: RfEndpointInput | undefined;
  frequencyMHz?: number | undefined;
  channelWidthMHz?: number | undefined;
  txPowerDbm?: number | null | undefined;
  polarization?: RfLink["polarization"] | null | undefined;
  targetAvailabilityPercent?: number | null | undefined;
  state?: RfLink["state"] | undefined;
}

export interface RfDataReferenceInput {
  id: string;
  kind:
    | "terrain"
    | "surface"
    | "clutter"
    | "atmosphere"
    | "catalog"
    | "regulatory"
    | "survey"
    | "other";
  source: string;
  sourceRevision?: string | undefined;
  retrievedAt?: string | undefined;
  checksum?: string | undefined;
  uri?: string | undefined;
  coverage?: "full" | "partial" | "point" | "unknown" | undefined;
  provenance: {
    method: "manual" | "import" | "agent" | "vendor" | "derived";
    source?: string | undefined;
    sourceRevision?: string | undefined;
    confidence?: number | undefined;
    notes?: string | undefined;
  };
}

export interface RfEndpointChainDesignInput {
  radio: {
    deviceId?: string | undefined;
    equipmentId?: string | undefined;
    txPowerDbm?: number | undefined;
    receiverThresholdDbm?: number | undefined;
    noiseFigureDb?: number | undefined;
    modulation?: string | undefined;
    dataRateMbps?: number | undefined;
  };
  antenna: {
    equipmentId?: string | undefined;
    gainDbi?: number | undefined;
    heightAglM?: number | undefined;
    azimuthDeg?: number | undefined;
    mechanicalTiltDeg?: number | undefined;
    polarization?: "horizontal" | "vertical" | "dual" | "circular" | undefined;
  };
  feederLossDb?: number | undefined;
  connectorLossDb?: number | undefined;
  miscellaneousLossDb?: number | undefined;
}

export interface RfPathDesignInputValue {
  frequencyMHz?: number | undefined;
  channelWidthMHz?: number | undefined;
  distanceKm?: number | undefined;
  polarization?: "horizontal" | "vertical" | "dual" | "circular" | undefined;
  targetAvailabilityPercent?: number | undefined;
  terrainProfile?:
    | {
        status: "available" | "partial" | "missing";
        referenceId?: string | undefined;
        horizontalDatum?: string | undefined;
        verticalDatum?: string | undefined;
        sampleSpacingM?: number | undefined;
        sampleCount?: number | undefined;
      }
    | undefined;
}

export interface RfDesignCreateInput {
  id: string;
  scenarioId: string;
  rfLinkId: string;
  name: string;
  status: "incomplete" | "ready";
  endpointA: RfEndpointChainDesignInput;
  endpointB: RfEndpointChainDesignInput;
  path: RfPathDesignInputValue;
  requestedModels: string[];
  missingInputs: RfMissingInput[];
  references: RfDataReferenceInput[];
  notes?: string | undefined;
}

export interface RfDesignPatchInput {
  name?: string | undefined;
  status?: RfDesignRecord["status"] | undefined;
  endpointA?: RfEndpointChainDesignInput | undefined;
  endpointB?: RfEndpointChainDesignInput | undefined;
  path?: RfPathDesignInputValue | undefined;
  requestedModels?: string[] | undefined;
  missingInputs?: RfMissingInput[] | undefined;
  references?: RfDataReferenceInput[] | undefined;
  supersededByDesignId?: string | null | undefined;
  notes?: string | null | undefined;
}

export interface PersistScalarLinkBudgetInput extends WriteEnvelope {
  calculation_id: string;
  design_id: string;
  transmit_power_dbm?: number | undefined;
  transmitter_cable_loss_db?: number | undefined;
  transmitter_miscellaneous_loss_db?: number | undefined;
  transmitter_antenna_gain_dbi?: number | undefined;
  path_loss_db?: number | undefined;
  receiver_antenna_gain_dbi?: number | undefined;
  receiver_cable_loss_db?: number | undefined;
  receiver_miscellaneous_loss_db?: number | undefined;
  receiver_sensitivity_dbm?: number | undefined;
  input_provenance?: CalculationInputProvenance[] | undefined;
}

export interface PersistStoredLinkFsplInput extends WriteEnvelope {
  calculation_id: string;
  design_id: string;
}

export interface RfCalculationWriteResult extends WriteResult {
  calculation: RfCalculationRecord;
}

export type ExternalImportSourceInput =
  | { encoding: "utf8"; content: string; file_name?: string | undefined }
  | { encoding: "base64"; content: string; file_name?: string | undefined };

export interface ExternalImportInspectInput {
  format: ImportFormat;
  source: ExternalImportSourceInput;
}

export interface ExternalImportPreviewInput extends ExternalImportInspectInput {
  mapping: ImportFieldMapping;
  scenario_ref?: string | undefined;
  application?: ImportApplication | undefined;
}

export interface ExternalImportApplyInput extends ExternalImportPreviewInput, WriteEnvelope {}

export interface ImportApplyResult extends Omit<WriteResult, "reversal"> {
  applied_import: {
    source_sha256: string;
    source_byte_length: number;
    format: ImportFormat;
    scenario_ref: string;
    record_count: number;
  };
  reversal: WriteResult["reversal"] & {
    effects: Array<{
      entity_type: EntityType;
      entity_id: string;
      reversal_action: "delete_created" | "restore_previous";
    }>;
  };
}

export interface ServiceOptions {
  repository: ProjectRepository;
  scope: ConnectionScope;
  now?: () => string;
  /** Audit identity for service writes. MCP keeps the backwards-compatible agent default. */
  actorType?: "human" | "agent" | "system";
  /** Project provenance method for records created through this service. */
  provenanceMethod?: "manual" | "agent";
  /** Human-readable source retained with durable RF calculation evidence. */
  provenanceSource?: string;
}

export interface EquipmentDraftInput {
  id: string;
  manufacturer: string;
  model: string;
  kind: EquipmentKind;
  sources: readonly SourceReference[];
  specifications?: Record<string, JsonValue> | undefined;
  configuration?: EquipmentConfigurationInput | undefined;
}

export interface EquipmentDraftPatch {
  manufacturer?: string | undefined;
  model?: string | undefined;
  kind?: EquipmentKind | undefined;
  sources?: readonly SourceReference[] | undefined;
  specifications?: Record<string, JsonValue> | undefined;
  configuration?: EquipmentConfigurationInput | undefined;
}

export type EquipmentConfigurationInput = Pick<EquipmentConfiguration, "productId"> & {
  [Field in Exclude<keyof EquipmentConfiguration, "productId">]?:
    | EquipmentConfiguration[Field]
    | undefined;
};

export type EquipmentKind = "radio" | "antenna" | "router" | "switch" | "power" | "other";

/**
 * Reported when an edit to an equipment binding that several scenarios depend on was applied as a
 * scenario-owned copy. The caller must use `equipment_id` for further edits; the shared binding
 * named by `source_equipment_id` is unchanged.
 */
export interface EquipmentCopyOnWrite {
  source_equipment_id: string;
  equipment_id: string;
  scenario_ref: string;
  repointed_device_ids: string[];
  repointed_rf_link_ids: string[];
  reason: string;
}

export interface EquipmentWriteResult extends WriteResult {
  copy_on_write?: EquipmentCopyOnWrite | undefined;
}

export interface AntennaPatternImportInput extends WriteEnvelope {
  equipment_id: string;
  format: "csv" | "json";
  content: string;
  angle_unit: PatternParseOptions["angleUnit"];
  value_unit: "dB";
  value_convention: PatternParseOptions["valueConvention"];
  scenario_ref?: string | undefined;
}

export interface AntennaPatternPreviewInput {
  format: "csv" | "json";
  content: string;
  angle_unit: PatternParseOptions["angleUnit"];
  value_unit: "dB";
  value_convention: PatternParseOptions["valueConvention"];
}

export interface ReportInput {
  generated_at: string;
  scenario_ref?: string | undefined;
  include_csv?: boolean | undefined;
  security_profile?: "customer" | "internal" | undefined;
}

export interface PtpAssessmentInput extends Omit<ReportInput, "include_csv"> {
  link_id?: string | undefined;
  include_markdown?: boolean | undefined;
}

export interface BomReportInput extends ReportInput {
  include_procurement_csv?: boolean | undefined;
}

export interface CapacityReportInput extends ReportInput {
  capacity_inputs: LinkCapacityInput[];
}

export interface CalculateLinkInput {
  from_site_id: string;
  to_site_id: string;
  frequency_mhz: number;
  transmit_power_dbm: number;
  transmitter_antenna_gain_dbi: number;
  receiver_antenna_gain_dbi: number;
  transmitter_cable_loss_db?: number | undefined;
  receiver_cable_loss_db?: number | undefined;
  receiver_sensitivity_dbm?: number | undefined;
}

export interface PersistRfCalculationInput extends WriteEnvelope {
  calculation_id: string;
  design_id: string;
}

export interface CalculateGaseousAttenuationInput extends PersistRfCalculationInput {
  frequency_ghz: number;
  temperature_k: number;
  dry_air_pressure_hpa: number;
  water_vapour_partial_pressure_hpa?: number | undefined;
  water_vapour_density_g_m3?: number | undefined;
  path_length_km?: number | undefined;
}

export interface CalculateRainAttenuationInput extends PersistRfCalculationInput {
  input_provenance?: CalculationInputProvenance[] | undefined;
  frequency_ghz: number;
  path_length_km: number;
  path_elevation_angle_deg: number;
  polarization_tilt_angle_deg: number;
  rain_rate_exceeded_001_mm_h?: number | undefined;
  exceedance_percentage?: number | undefined;
  precipitation_phase?: "liquid-rain-only" | "mixed-or-wet-snow" | "unknown" | undefined;
}

export interface CalculationInputProvenance {
  source_id: string;
  source_type: "catalog" | "derived" | "import" | "manual" | "measurement" | "remote-dataset";
  name: string;
  version?: string | undefined;
  uri?: string | undefined;
  retrieved_at?: string | undefined;
  license?: string | undefined;
  checksum?: string | undefined;
  resolution_m?: number | undefined;
  notes?: string | undefined;
}

export interface CalculatePropagationOutageInput extends PersistRfCalculationInput {
  parameters: import("zod/v4").infer<
    typeof import("./propagation-outage-schema.js").propagationOutageParametersSchema
  >;
  input_provenance?: CalculationInputProvenance[] | undefined;
}

export interface CalculateMultipathOutageInput extends PersistRfCalculationInput {
  frequency_ghz: number;
  path_length_km: number;
  fade_depth_db: number;
  transmitter_antenna_altitude_m_amsl: number;
  receiver_antenna_altitude_m_amsl: number;
  mean_terrain_elevation_m_amsl: number;
  mean_terrain_excludes_trees?: boolean | undefined;
  geoclimatic_factor_worst_month_percent?: number | undefined;
  refractivity_increase_dnd75_n_units?: number | undefined;
  path_clearance_condition?:
    | "grazing-or-better-at-k-1.33"
    | "below-grazing-at-k-1.33"
    | "unknown"
    | undefined;
  input_provenance?: CalculationInputProvenance[] | undefined;
}

export interface CalculateAverageTerrainDiffractionInput extends PersistRfCalculationInput {
  frequency_ghz: number;
  distance_from_transmitter_km: number;
  distance_to_receiver_km: number;
  path_clearance_above_obstruction_m: number;
  terrain_model?: "average" | "single-knife-edge" | "smooth-earth" | "irregular" | undefined;
  clutter_treatment?: "included-in-obstruction-clearance" | "not-included" | "unknown" | undefined;
  input_provenance?: CalculationInputProvenance[] | undefined;
}

export interface CalculateTerrestrialClutterInput extends PersistRfCalculationInput {
  frequency_ghz: number;
  path_length_km: number;
  percentage_locations: number;
  cluttered_terminal_count: 1 | 2;
  environment?: "urban-or-suburban" | "other" | "unknown" | undefined;
  terminal_height_condition?:
    | "well-below-clutter"
    | "not-well-below-clutter"
    | "unknown"
    | undefined;
  underlying_model_clutter_accounting?:
    | "not-accounted"
    | "already-accounted"
    | "unknown"
    | undefined;
  input_provenance?: CalculationInputProvenance[] | undefined;
}

export interface AnalyzeTerrainPackageInput {
  content?: string | undefined;
  package_ref?: string | undefined;
  frequency_ghz: number;
  transmitter_antenna_height_m_agl: number;
  receiver_antenna_height_m_agl: number;
  maximum_recommended_sample_spacing_m: number;
}

export interface SweepTerrainHeightsInput {
  content?: string | undefined;
  package_ref?: string | undefined;
  frequency_ghz: number;
  transmitter_height_options_m_agl: number[];
  receiver_height_options_m_agl: number[];
  maximum_recommended_sample_spacing_m: number;
  required_fresnel_clearance_ratio?: number | undefined;
  budget?:
    | {
        transmit_power_dbm: number;
        transmitter_antenna_gain_dbi: number;
        receiver_antenna_gain_dbi: number;
        transmitter_cable_loss_db?: number | undefined;
        receiver_cable_loss_db?: number | undefined;
        receiver_sensitivity_dbm?: number | undefined;
      }
    | undefined;
}

export interface EvaluateCoverageInput {
  frequency_mhz: number;
  threshold_dbm: number;
  candidates: Array<{
    ref: string;
    latitude: number;
    longitude: number;
    antenna_height_m_agl?: number | undefined;
  }>;
  subscribers: Array<{
    ref: string;
    latitude: number;
    longitude: number;
    antenna_height_m_agl?: number | undefined;
  }>;
  transmit_power_dbm: number;
  transmitter_antenna_gain_dbi: number;
  receiver_antenna_gain_dbi: number;
  transmitter_cable_loss_db?: number | undefined;
  receiver_cable_loss_db?: number | undefined;
  max_selected_candidates?: number | undefined;
  include_pairs?: boolean | undefined;
}
