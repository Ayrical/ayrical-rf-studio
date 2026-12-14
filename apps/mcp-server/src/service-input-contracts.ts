import { ITU_CLIMATE_DATASETS, ITU_CLIMATE_MAX_BYTES } from "@ayrical-rf/terrain-core";
import { z } from "zod/v4";
import { itmPartialParametersSchema } from "./itm-native.js";
import { pmpEvaluationInputSchema } from "./pmp-schemas.js";
import { propagationOutageParametersSchema } from "./propagation-outage-schema.js";
import type { PlannerMcpService } from "./service.js";
import {
  antennaPatternInput,
  bomReportInput,
  calculationProvenanceSchema,
  capacityInputSchema,
  deviceCreateSchema,
  devicePatchSchema,
  equipmentDraftSchema,
  equipmentPatchSchema,
  externalImportSource,
  formatSchema,
  identifier,
  importApplicationSchema,
  importMappingSchema,
  interfaceCreateSchema,
  interfacePatchSchema,
  ipAddressCreateSchema,
  ipAddressPatchSchema,
  ipPrefixCreateSchema,
  ipPrefixPatchSchema,
  namedRevisionInputSchema,
  packageContent,
  persistScalarLinkBudgetSchema,
  radioSelectionInput,
  reportInput,
  reportWithCsvInput,
  rfDesignCreateSchema,
  rfDesignPatchSchema,
  rfLinkCreateSchema,
  rfLinkPatchSchema,
  scenarioCreateSchema,
  scenarioRevisionRestoreInputSchema,
  siteCreateSchema,
  sitePatchSchema,
  writeEnvelope,
} from "./tool-schemas.js";

type PlannerServiceMethod = Exclude<
  {
    [K in keyof PlannerMcpService]: PlannerMcpService[K] extends (...args: never[]) => unknown
      ? K
      : never;
  }[keyof PlannerMcpService],
  undefined
>;

type ServiceInputShape = Record<string, z.ZodType>;

const scenarioPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(512).optional(),
    description: z.string().max(50_000).nullable().optional(),
    state: z.enum(["draft", "in-review", "approved"]).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "patch must contain at least one field");

const revisionDiffLimits = {
  scenario_ref: identifier.optional(),
  max_changes: z.number().int().min(1).max(100_000).optional(),
  max_paths_per_change: z.number().int().min(1).max(100_000).optional(),
  max_serialized_bytes: z
    .number()
    .int()
    .min(1_024)
    .max(50 * 1024 * 1024)
    .optional(),
};

const durableCalculationInput = {
  ...writeEnvelope,
  calculation_id: identifier,
  design_id: identifier,
};

/**
 * Transport-free runtime contracts for every public PlannerMcpService method.
 * MCP registrations consume these raw shapes directly; other adapters parse
 * through parsePlannerServiceInput so nested defaults and transforms agree.
 */
export const PLANNER_SERVICE_INPUT_SHAPES = {
  addAttachment: {
    ...writeEnvelope,
    attachment: z
      .object({
        id: identifier,
        scenarioId: identifier.optional(),
        target: z
          .object({
            entityType: z.enum(["site", "rfLink", "device", "project"]),
            entityId: identifier.optional(),
          })
          .strict(),
        kind: z.enum([
          "fcc-asr",
          "fcc-uls",
          "structure-inspection",
          "photo",
          "survey",
          "drawing",
          "other",
        ]),
        filename: z.string().trim().min(1).max(1_024),
        mediaType: z.string().trim().min(1).max(256),
        effectiveAt: z.string().max(64).optional(),
        title: z.string().max(1_024).optional(),
        notes: z.string().max(50_000).optional(),
        tags: z.array(z.string().max(256)).max(1_000),
        source: z
          .object({ encoding: z.literal("base64"), content: z.string().max(14 * 1024 * 1024) })
          .strict(),
      })
      .strict(),
  },
  listAttachments: {
    scenario_ref: identifier.optional(),
    entity_type: z.enum(["site", "rfLink", "device", "project"]).optional(),
    entity_id: identifier.optional(),
  },
  getAttachment: { attachment_id: identifier },
  removeAttachment: { ...writeEnvelope, attachment_id: identifier },
  lookupClimateGrid: {
    dataset: z.enum(ITU_CLIMATE_DATASETS),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    source: z
      .object({
        file_name: z.string().min(1).max(128),
        encoding: z.literal("utf8"),
        content: z.string().min(1).max(ITU_CLIMATE_MAX_BYTES),
        retrieved_at: z.string().datetime(),
        sha256: z
          .string()
          .regex(/^[a-f0-9]{64}$/)
          .optional(),
        no_data_value: z.number().finite().optional(),
      })
      .strict(),
  },
  getProject: {},
  validateProject: {},
  listTransactions: {
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(1_000).optional(),
  },
  getTransaction: { transaction_id: identifier },
  listNamedRevisions: {
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(1_000).optional(),
  },
  getNamedRevision: { revision_id: identifier },
  compareProjectRevisions: {
    left_revision: z.number().int().nonnegative(),
    right_revision: z.number().int().nonnegative(),
    ...revisionDiffLimits,
  },
  compareNamedRevisions: {
    left_revision_id: identifier,
    right_revision_id: identifier,
    ...revisionDiffLimits,
  },
  createNamedRevision: { ...writeEnvelope, revision: namedRevisionInputSchema },
  revertTransaction: { ...writeEnvelope, transaction_id: identifier },
  listScenarios: {},
  getScenario: { scenario_id: identifier, include_state: z.boolean().optional() },
  compareScenarios: { left_scenario_id: identifier, right_scenario_id: identifier },
  previewScenarioMerge: { source_scenario_id: identifier, target_scenario_id: identifier },
  mergeScenario: {
    ...writeEnvelope,
    source_scenario_id: identifier,
    target_scenario_id: identifier,
    preview_token: identifier,
    confirm_reviewed: z.literal(true),
  },
  createScenario: { ...writeEnvelope, scenario: scenarioCreateSchema },
  cloneScenario: {
    ...writeEnvelope,
    clone: z.object({ sourceScenarioId: identifier, target: scenarioCreateSchema }).strict(),
  },
  restoreScenarioFromRevision: { ...writeEnvelope, ...scenarioRevisionRestoreInputSchema.shape },
  updateScenario: { ...writeEnvelope, scenario_id: identifier, patch: scenarioPatchSchema },
  archiveScenario: { ...writeEnvelope, scenario_id: identifier },

  listSites: { scenario_ref: identifier.optional() },
  getSite: { site_id: identifier },
  createSite: { ...writeEnvelope, site: siteCreateSchema },
  updateSite: { ...writeEnvelope, site_id: identifier, patch: sitePatchSchema },
  deleteSite: { ...writeEnvelope, site_id: identifier },
  listDevices: { scenario_ref: identifier.optional(), site_id: identifier.optional() },
  getDevice: { device_id: identifier },
  createDevice: { ...writeEnvelope, device: deviceCreateSchema },
  updateDevice: { ...writeEnvelope, device_id: identifier, patch: devicePatchSchema },
  deleteDevice: { ...writeEnvelope, device_id: identifier },
  listInterfaces: { scenario_ref: identifier.optional(), device_id: identifier.optional() },
  getInterface: { interface_id: identifier },
  createInterface: { ...writeEnvelope, interface: interfaceCreateSchema },
  updateInterface: {
    ...writeEnvelope,
    interface_id: identifier,
    patch: interfacePatchSchema,
  },
  deleteInterface: { ...writeEnvelope, interface_id: identifier },
  listIpPrefixes: { scenario_ref: identifier.optional() },
  getIpPrefix: { prefix_id: identifier },
  createIpPrefix: { ...writeEnvelope, ip_prefix: ipPrefixCreateSchema },
  updateIpPrefix: { ...writeEnvelope, prefix_id: identifier, patch: ipPrefixPatchSchema },
  deleteIpPrefix: { ...writeEnvelope, prefix_id: identifier },
  listIpAddresses: {
    scenario_ref: identifier.optional(),
    interface_id: identifier.optional(),
    prefix_id: identifier.optional(),
  },
  getIpAddress: { address_id: identifier },
  createIpAddress: { ...writeEnvelope, ip_address: ipAddressCreateSchema },
  updateIpAddress: { ...writeEnvelope, address_id: identifier, patch: ipAddressPatchSchema },
  deleteIpAddress: { ...writeEnvelope, address_id: identifier },
  listRfLinks: { scenario_ref: identifier.optional(), site_id: identifier.optional() },
  getRfLink: { rf_link_id: identifier },
  createRfLink: { ...writeEnvelope, rf_link: rfLinkCreateSchema },
  updateRfLink: { ...writeEnvelope, rf_link_id: identifier, patch: rfLinkPatchSchema },
  deleteRfLink: { ...writeEnvelope, rf_link_id: identifier },

  listPmpEvaluations: { scenario_ref: identifier.optional() },
  getPmpEvaluation: { evaluation_id: identifier },
  evaluatePmpSector: {
    ...writeEnvelope,
    evaluation_id: identifier,
    scenario_ref: identifier,
    inputs: pmpEvaluationInputSchema,
  },
  calculateStoredRfLink: { rf_link_id: identifier },
  listRfDesigns: { scenario_ref: identifier.optional(), rf_link_id: identifier.optional() },
  getRfDesign: { design_id: identifier },
  createRfDesign: { ...writeEnvelope, design: rfDesignCreateSchema },
  updateRfDesign: { ...writeEnvelope, design_id: identifier, patch: rfDesignPatchSchema },
  listRfCalculations: {
    scenario_ref: identifier.optional(),
    rf_link_id: identifier.optional(),
    design_id: identifier.optional(),
    status: z.enum(["blocked", "complete", "partial", "failed", "stale"]).optional(),
  },
  getRfCalculation: { calculation_id: identifier },
  calculateAndPersistScalarLinkBudget: {
    ...writeEnvelope,
    ...persistScalarLinkBudgetSchema,
  },
  calculateAndPersistStoredLinkFspl: { ...durableCalculationInput },
  calculateLink: {
    from_site_id: identifier,
    to_site_id: identifier,
    frequency_mhz: z.number().positive().max(1_000_000),
    transmit_power_dbm: z.number().finite(),
    transmitter_antenna_gain_dbi: z.number().finite(),
    receiver_antenna_gain_dbi: z.number().finite(),
    transmitter_cable_loss_db: z.number().nonnegative().optional(),
    receiver_cable_loss_db: z.number().nonnegative().optional(),
    receiver_sensitivity_dbm: z.number().finite().optional(),
  },
  calculateItmPointToPoint: {
    ...durableCalculationInput,
    content: packageContent.optional(),
    parameters: itmPartialParametersSchema,
  },
  getItmEngineCapability: {},
  calculateGaseousAttenuation: {
    ...durableCalculationInput,
    frequency_ghz: z.number().min(1).max(1_000),
    temperature_k: z.number().positive().max(1_000),
    dry_air_pressure_hpa: z.number().nonnegative().max(2_000),
    water_vapour_partial_pressure_hpa: z.number().nonnegative().max(500).optional(),
    water_vapour_density_g_m3: z.number().nonnegative().max(500).optional(),
    path_length_km: z.number().positive().max(100_000).optional(),
  },
  calculateRainAttenuation: {
    input_provenance: z.array(calculationProvenanceSchema).min(1).max(100).optional(),
    ...durableCalculationInput,
    frequency_ghz: z.number().min(1).max(1_000),
    path_length_km: z.number().positive().max(1_000_000),
    path_elevation_angle_deg: z.number().min(-90).max(90),
    polarization_tilt_angle_deg: z.number().min(0).max(90),
    rain_rate_exceeded_001_mm_h: z.number().positive().max(10_000).optional(),
    exceedance_percentage: z.number().min(0.001).max(1).optional(),
    precipitation_phase: z.enum(["liquid-rain-only", "mixed-or-wet-snow", "unknown"]).optional(),
  },
  calculatePropagationOutage: {
    ...durableCalculationInput,
    parameters: propagationOutageParametersSchema,
    input_provenance: z.array(calculationProvenanceSchema).min(1).max(100).optional(),
  },
  calculateMultipathOutage: {
    ...durableCalculationInput,
    frequency_ghz: z.number().positive().max(1_000),
    path_length_km: z.number().positive().max(1_000_000),
    fade_depth_db: z.number().nonnegative().max(1_000),
    transmitter_antenna_altitude_m_amsl: z.number().min(-1_000).max(100_000),
    receiver_antenna_altitude_m_amsl: z.number().min(-1_000).max(100_000),
    mean_terrain_elevation_m_amsl: z.number().min(-1_000).max(100_000),
    mean_terrain_excludes_trees: z.boolean().optional(),
    geoclimatic_factor_worst_month_percent: z.number().positive().max(100).optional(),
    refractivity_increase_dnd75_n_units: z.number().nonnegative().max(1_000).optional(),
    path_clearance_condition: z
      .enum(["grazing-or-better-at-k-1.33", "below-grazing-at-k-1.33", "unknown"])
      .optional(),
    input_provenance: z.array(calculationProvenanceSchema).min(1).max(100).optional(),
  },
  calculateAverageTerrainDiffraction: {
    ...durableCalculationInput,
    frequency_ghz: z.number().positive().max(1_000),
    distance_from_transmitter_km: z.number().positive().max(1_000_000),
    distance_to_receiver_km: z.number().positive().max(1_000_000),
    path_clearance_above_obstruction_m: z.number().min(-1_000_000).max(1_000_000),
    terrain_model: z.enum(["average", "single-knife-edge", "smooth-earth", "irregular"]).optional(),
    clutter_treatment: z
      .enum(["included-in-obstruction-clearance", "not-included", "unknown"])
      .optional(),
    input_provenance: z.array(calculationProvenanceSchema).min(1).max(100).optional(),
  },
  calculateTerrestrialClutter: {
    ...durableCalculationInput,
    frequency_ghz: z.number().min(0.5).max(67),
    path_length_km: z.number().positive().max(1_000_000),
    percentage_locations: z.number().gt(0).lt(100),
    cluttered_terminal_count: z.union([z.literal(1), z.literal(2)]),
    environment: z.enum(["urban-or-suburban", "other", "unknown"]).optional(),
    terminal_height_condition: z
      .enum(["well-below-clutter", "not-well-below-clutter", "unknown"])
      .optional(),
    underlying_model_clutter_accounting: z
      .enum(["not-accounted", "already-accounted", "unknown"])
      .optional(),
    input_provenance: z.array(calculationProvenanceSchema).min(1).max(100).optional(),
  },
  analyzeTerrainPackage: {
    content: z
      .string()
      .min(1)
      .max(5 * 1024 * 1024)
      .optional(),
    package_ref: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    frequency_ghz: z.number().positive().max(1_000),
    transmitter_antenna_height_m_agl: z.number().nonnegative().max(100_000),
    receiver_antenna_height_m_agl: z.number().nonnegative().max(100_000),
    maximum_recommended_sample_spacing_m: z.number().positive().max(1_000_000),
  },
  sweepTerrainHeights: {
    content: z
      .string()
      .min(1)
      .max(5 * 1024 * 1024)
      .optional(),
    package_ref: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    frequency_ghz: z.number().positive().max(1_000),
    transmitter_height_options_m_agl: z.array(z.number().min(0).max(3_000)).min(1).max(32),
    receiver_height_options_m_agl: z.array(z.number().min(0).max(3_000)).min(1).max(32),
    maximum_recommended_sample_spacing_m: z.number().positive().max(1_000_000),
    required_fresnel_clearance_ratio: z.number().min(0).max(3).optional(),
    budget: z
      .object({
        transmit_power_dbm: z.number().finite(),
        transmitter_antenna_gain_dbi: z.number().finite(),
        receiver_antenna_gain_dbi: z.number().finite(),
        transmitter_cable_loss_db: z.number().nonnegative().optional(),
        receiver_cable_loss_db: z.number().nonnegative().optional(),
        receiver_sensitivity_dbm: z.number().finite().optional(),
      })
      .strict()
      .optional(),
  },
  evaluateCoverage: {
    frequency_mhz: z.number().positive().max(1_000_000),
    threshold_dbm: z.number().finite(),
    candidates: z
      .array(
        z
          .object({
            ref: z.string().min(1).max(128),
            latitude: z.number().min(-90).max(90),
            longitude: z.number().min(-180).max(180),
            antenna_height_m_agl: z.number().nonnegative().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(64),
    subscribers: z
      .array(
        z
          .object({
            ref: z.string().min(1).max(128),
            latitude: z.number().min(-90).max(90),
            longitude: z.number().min(-180).max(180),
            antenna_height_m_agl: z.number().nonnegative().optional(),
          })
          .strict(),
      )
      .min(1)
      .max(4_096),
    transmit_power_dbm: z.number().finite(),
    transmitter_antenna_gain_dbi: z.number().finite(),
    receiver_antenna_gain_dbi: z.number().finite(),
    transmitter_cable_loss_db: z.number().nonnegative().optional(),
    receiver_cable_loss_db: z.number().nonnegative().optional(),
    max_selected_candidates: z.number().int().min(1).max(64).optional(),
    include_pairs: z.boolean().optional(),
  },

  selectRadios: radioSelectionInput,
  listManufacturerPlaceholders: {},
  listEquipment: {},
  getEquipment: { equipment_id: identifier },
  createEquipmentDraft: { ...writeEnvelope, equipment: equipmentDraftSchema },
  updateEquipmentDraft: {
    ...writeEnvelope,
    equipment_id: identifier,
    patch: equipmentPatchSchema,
    /** Required to edit a binding several scenarios depend on; the edit is then copied into it. */
    scenario_ref: identifier.optional(),
  },
  validateEquipmentRecord: { equipment_id: identifier },
  transitionEquipmentRecord: {
    ...writeEnvelope,
    equipment_id: identifier,
    to_status: z.enum(["validated", "reviewed", "published", "superseded"]),
    superseded_by_id: identifier.optional(),
  },
  previewAntennaPattern: { ...antennaPatternInput },
  importAntennaPattern: {
    ...writeEnvelope,
    equipment_id: identifier,
    ...antennaPatternInput,
    /** Required to edit a binding several scenarios depend on; the edit is then copied into it. */
    scenario_ref: identifier.optional(),
  },

  exportProjectPackage: {
    scenario_ref: identifier.optional(),
    response_mode: z.enum(["inline", "validated-manifest"]).optional(),
    format: z.enum(["package", "lpp", "geojson", "kml"]).optional(),
  },
  generatePtpAssessment: {
    ...reportInput,
    link_id: identifier.optional(),
    include_markdown: z.boolean().optional(),
  },
  generateBomReport: { ...bomReportInput },
  generateUsLicensingWorksheet: { ...reportWithCsvInput },
  generateAcceptanceTestPackage: { ...reportInput },
  generateCapacityReport: {
    ...reportWithCsvInput,
    capacity_inputs: z.array(capacityInputSchema).max(10_000),
  },
  inspectImport: { format: formatSchema, source: externalImportSource },
  previewImport: {
    format: formatSchema,
    source: externalImportSource,
    mapping: importMappingSchema,
    application: importApplicationSchema.optional(),
    scenario_ref: identifier.optional(),
  },
  applyImport: {
    ...writeEnvelope,
    format: formatSchema,
    source: externalImportSource,
    mapping: importMappingSchema,
    application: importApplicationSchema.optional(),
    scenario_ref: identifier.optional(),
  },
  importProjectPackage: { ...writeEnvelope, content: packageContent },
} as const satisfies Record<PlannerServiceMethod, ServiceInputShape>;

/** MCP intentionally keeps its existing smaller history page bound. */
export const MCP_LIST_TRANSACTIONS_INPUT_SHAPE = {
  ...PLANNER_SERVICE_INPUT_SHAPES.listTransactions,
  limit: z.number().int().min(1).max(500).optional(),
};

export const SERVICE_WRITE_ENVELOPE_FIELDS = [
  "expected_revision",
  "idempotency_key",
  "reason",
] as const;

const plannerServiceWriteIntentSchema = z
  .object({
    expected_revision: writeEnvelope.expected_revision.optional(),
    idempotency_key: writeEnvelope.idempotency_key.optional(),
    reason: writeEnvelope.reason,
  })
  .strict();

export function plannerServiceInputFields(method: PlannerServiceMethod): string[] {
  return Object.keys(PLANNER_SERVICE_INPUT_SHAPES[method]);
}

function plannerServicePayloadShape(method: PlannerServiceMethod): ServiceInputShape {
  const shape = PLANNER_SERVICE_INPUT_SHAPES[method] as ServiceInputShape;
  return Object.fromEntries(
    Object.entries(shape).filter(
      ([field]) =>
        !SERVICE_WRITE_ENVELOPE_FIELDS.includes(
          field as (typeof SERVICE_WRITE_ENVELOPE_FIELDS)[number],
        ),
    ),
  ) as ServiceInputShape;
}

/** JSON Schema for the caller-authored payload, derived from the runtime contract. */
export function plannerServicePayloadJsonSchema(
  method: PlannerServiceMethod,
): Record<string, unknown> {
  return z.toJSONSchema(z.strictObject(plannerServicePayloadShape(method))) as Record<
    string,
    unknown
  >;
}

export function parsePlannerServiceInput(
  method: PlannerServiceMethod,
  input: unknown,
): Record<string, unknown> {
  rejectDangerousObjectKeys(input);
  const shape = PLANNER_SERVICE_INPUT_SHAPES[method] as ServiceInputShape;
  return z.strictObject(shape).parse(input) as Record<string, unknown>;
}

/**
 * Parse only the caller-authored payload. Adapters use this before loading a
 * project or asking for destructive confirmation, then attach and validate the
 * write envelope immediately before invoking the service.
 */
export function parsePlannerServicePayload(
  method: PlannerServiceMethod,
  input: unknown,
): Record<string, unknown> {
  rejectDangerousObjectKeys(input);
  return z.strictObject(plannerServicePayloadShape(method)).parse(input) as Record<string, unknown>;
}

export function dangerousObjectKeyPaths(value: unknown): PropertyKey[][] {
  const paths: PropertyKey[][] = [];
  const visit = (candidate: unknown, path: PropertyKey[]) => {
    if (typeof candidate !== "object" || candidate === null) return;
    for (const key of Reflect.ownKeys(candidate)) {
      const nextPath = [...path, key];
      if (key === "__proto__" || key === "prototype" || key === "constructor") paths.push(nextPath);
      else visit(Reflect.get(candidate, key), nextPath);
    }
  };
  visit(value, []);
  return paths;
}

function rejectDangerousObjectKeys(value: unknown): void {
  const paths = dangerousObjectKeyPaths(value);
  if (paths.length === 0) return;
  throw new z.ZodError(
    paths.map((path) => ({
      code: "custom" as const,
      path,
      message: `Unrecognized key: "${String(path.at(-1))}"`,
      input: value,
    })),
  );
}

/** Validate the caller-supplied part of a write envelope before project I/O. */
export function parsePlannerServiceWriteIntent(input: unknown): {
  expected_revision?: number | undefined;
  idempotency_key?: string | undefined;
  reason: string;
} {
  return plannerServiceWriteIntentSchema.parse(input);
}
