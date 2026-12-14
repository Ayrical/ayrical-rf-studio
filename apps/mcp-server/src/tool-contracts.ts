import { z } from "zod/v4";
import { FEATURE_GROUPS, type FeatureGroup, MUTATING_TOOL_EFFECT_FEATURES } from "./policy.js";

export const TOOL_INVENTORY = [
  "lookup_climate_grid",
  "create_project",
  "get_project",
  "validate_project",
  "get_diagnostics",
  "export_project_package",
  "list_transactions",
  "get_transaction",
  "revert_transaction",
  "list_named_revisions",
  "get_named_revision",
  "compare_revisions",
  "compare_named_revisions",
  "create_named_revision",
  "restore_scenario_from_revision",
  "generate_ptp_assessment",
  "generate_bom_report",
  "generate_us_licensing_worksheet",
  "generate_acceptance_test_package",
  "generate_capacity_report",
  "list_scenarios",
  "get_scenario",
  "compare_scenarios",
  "preview_scenario_merge",
  "merge_scenario",
  "create_scenario",
  "clone_scenario",
  "update_scenario",
  "archive_scenario",
  "list_sites",
  "get_site",
  "list_devices",
  "get_device",
  "list_interfaces",
  "get_interface",
  "list_ip_prefixes",
  "get_ip_prefix",
  "list_ip_addresses",
  "get_ip_address",
  "create_site",
  "update_site",
  "delete_site",
  "create_device",
  "update_device",
  "delete_device",
  "create_interface",
  "update_interface",
  "delete_interface",
  "create_ip_prefix",
  "update_ip_prefix",
  "delete_ip_prefix",
  "create_ip_address",
  "update_ip_address",
  "delete_ip_address",
  "list_rf_links",
  "get_rf_link",
  "list_rf_designs",
  "get_rf_design",
  "list_rf_calculations",
  "list_pmp_evaluations",
  "get_pmp_evaluation",
  "evaluate_pmp_sector",
  "get_rf_calculation",
  "analyze_terrain_package",
  "sweep_terrain_heights",
  "evaluate_coverage",
  "get_itm_engine_capability",
  "calculate_stored_rf_link",
  "calculate_link",
  "calculate_itm_point_to_point",
  "calculate_gaseous_attenuation",
  "calculate_rain_attenuation",
  "calculate_propagation_outage",
  "calculate_multipath_outage",
  "calculate_average_terrain_diffraction",
  "calculate_terrestrial_clutter",
  "create_rf_design",
  "update_rf_design",
  "calculate_and_persist_scalar_link_budget",
  "calculate_and_persist_stored_link_fspl",
  "create_rf_link",
  "update_rf_link",
  "delete_rf_link",
  "inspect_import",
  "preview_import",
  "apply_import",
  "import_project_package",
  "select_radios",
  "list_manufacturer_placeholders",
  "list_equipment",
  "get_equipment",
  "validate_equipment_record",
  "preview_antenna_pattern",
  "create_equipment_draft",
  "update_equipment_draft",
  "import_antenna_pattern",
  "transition_equipment_record",
  "acquire_terrain_profile",
  "list_datasets",
  "discover_datasets",
  "download_dataset",
  "dataset_status",
  "dataset_inventory",
  "discard_dataset",
  "add_attachment",
  "list_attachments",
  "get_attachment",
] as const;

export type PlannerToolName = (typeof TOOL_INVENTORY)[number];

const projectTools = new Set<PlannerToolName>([
  "create_project",
  "get_project",
  "validate_project",
  "get_diagnostics",
  "export_project_package",
  "list_scenarios",
  "get_scenario",
  "compare_scenarios",
  "preview_scenario_merge",
  "merge_scenario",
  "create_scenario",
  "clone_scenario",
  "update_scenario",
  "archive_scenario",
  "restore_scenario_from_revision",
]);
const historyTools = new Set<PlannerToolName>([
  "list_transactions",
  "get_transaction",
  "revert_transaction",
  "list_named_revisions",
  "get_named_revision",
  "compare_revisions",
  "compare_named_revisions",
  "create_named_revision",
]);
const reportTools = new Set<PlannerToolName>([
  "generate_ptp_assessment",
  "generate_bom_report",
  "generate_us_licensing_worksheet",
  "generate_acceptance_test_package",
  "generate_capacity_report",
]);
const topologyTools = new Set<PlannerToolName>([
  "list_sites",
  "get_site",
  "list_devices",
  "get_device",
  "list_interfaces",
  "get_interface",
  "list_ip_prefixes",
  "get_ip_prefix",
  "list_ip_addresses",
  "get_ip_address",
  "create_site",
  "update_site",
  "delete_site",
  "create_device",
  "update_device",
  "delete_device",
  "create_interface",
  "update_interface",
  "delete_interface",
  "create_ip_prefix",
  "update_ip_prefix",
  "delete_ip_prefix",
  "create_ip_address",
  "update_ip_address",
  "delete_ip_address",
]);
const rfTools = new Set<PlannerToolName>([
  "list_rf_links",
  "get_rf_link",
  "list_rf_designs",
  "get_rf_design",
  "list_rf_calculations",
  "list_pmp_evaluations",
  "get_pmp_evaluation",
  "evaluate_pmp_sector",
  "get_rf_calculation",
  "analyze_terrain_package",
  "sweep_terrain_heights",
  "evaluate_coverage",
  "get_itm_engine_capability",
  "calculate_stored_rf_link",
  "calculate_link",
  "calculate_itm_point_to_point",
  "calculate_gaseous_attenuation",
  "calculate_rain_attenuation",
  "calculate_propagation_outage",
  "calculate_multipath_outage",
  "calculate_average_terrain_diffraction",
  "calculate_terrestrial_clutter",
  "create_rf_design",
  "update_rf_design",
  "calculate_and_persist_scalar_link_budget",
  "calculate_and_persist_stored_link_fspl",
  "create_rf_link",
  "update_rf_link",
  "delete_rf_link",
]);
const importTools = new Set<PlannerToolName>([
  "inspect_import",
  "preview_import",
  "apply_import",
  "import_project_package",
]);
const catalogTools = new Set<PlannerToolName>([
  "select_radios",
  "list_manufacturer_placeholders",
  "list_equipment",
  "get_equipment",
  "validate_equipment_record",
  "preview_antenna_pattern",
  "create_equipment_draft",
  "update_equipment_draft",
  "import_antenna_pattern",
  "transition_equipment_record",
]);
/**
 * Dataset tools are deliberately outside MUTATING_TOOL_EFFECT_FEATURES. They may perform fixed-
 * endpoint egress or mutate only the managed local dataset cache; --read-only protects the
 * project ledger, while disabling this entire feature group is the egress/cache off switch.
 */
const datasetTools = new Set<PlannerToolName>([
  "lookup_climate_grid",
  "acquire_terrain_profile",
  "list_datasets",
  "discover_datasets",
  "download_dataset",
  "dataset_status",
  "dataset_inventory",
  "discard_dataset",
]);
const attachmentTools = new Set<PlannerToolName>([
  "add_attachment",
  "list_attachments",
  "get_attachment",
]);

export function featureForTool(tool: PlannerToolName): FeatureGroup {
  for (const [feature, tools] of [
    ["projects", projectTools],
    ["history", historyTools],
    ["reports", reportTools],
    ["topology", topologyTools],
    ["rf", rfTools],
    ["imports", importTools],
    ["catalog", catalogTools],
    ["datasets", datasetTools],
    ["attachments", attachmentTools],
  ] as const) {
    if (tools.has(tool)) return feature;
  }
  throw new Error(`Tool '${tool}' has no feature-group contract`);
}

export function isPlannerToolName(name: string): name is PlannerToolName {
  return (TOOL_INVENTORY as readonly string[]).includes(name);
}

const revision = z.number().int().nonnegative();
const jsonObject = z.record(z.string(), z.json());
export const entityOutputSchema = jsonObject.refine(
  (value) => typeof value.id === "string" && value.id.length > 0,
  "entity output requires a non-empty id",
);

const rfCalculationOutputSchema = z
  .object({
    id: z.string().min(1),
    recordVersion: z.literal(2),
    scenarioId: z.string().min(1),
    rfLinkId: z.string().min(1),
    designId: z.string().min(1),
    designRevision: z.number().int().positive(),
    dependencyFingerprint: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
    model: z
      .object({
        id: z.string().min(1),
        version: z.string().min(1),
        implementation: z.string().min(1),
      })
      .strict(),
    status: z.enum(["blocked", "complete", "partial", "failed", "stale"]),
    inputs: jsonObject,
    inputChecksum: z.string().regex(/^sha256:[0-9a-f]{64}$/u),
    outputs: jsonObject.optional(),
    missingInputs: z.array(
      z
        .object({
          path: z.string().min(1),
          reason: z.string().min(1),
          requiredBy: z.array(z.string().min(1)).min(1),
        })
        .strict(),
    ),
    warnings: z.array(z.string()),
    references: z.array(jsonObject),
    calculatedAt: z.string().optional(),
    failure: z
      .object({
        code: z.string().min(1),
        message: z.string().min(1),
        details: jsonObject.optional(),
      })
      .strict()
      .optional(),
    stalenessReason: z.string().min(1).optional(),
    provenance: jsonObject,
  })
  .strict()
  .superRefine((calculation, context) => {
    const outputBearing = ["complete", "partial", "stale"].includes(calculation.status);
    if (outputBearing !== (calculation.outputs !== undefined)) {
      context.addIssue({
        code: "custom",
        message: outputBearing
          ? "output-bearing status requires outputs"
          : "status forbids outputs",
        path: ["outputs"],
      });
    }
    if (
      (calculation.status === "blocked" || calculation.status === "partial") &&
      calculation.missingInputs.length === 0
    ) {
      context.addIssue({
        code: "custom",
        message: `${calculation.status} status requires missing-input evidence`,
        path: ["missingInputs"],
      });
    }
    if ((calculation.status === "failed") !== (calculation.failure !== undefined)) {
      context.addIssue({
        code: "custom",
        message: "failure evidence must appear only for failed status",
        path: ["failure"],
      });
    }
    if ((calculation.status === "stale") !== (calculation.stalenessReason !== undefined)) {
      context.addIssue({
        code: "custom",
        message: "staleness reason must appear only for stale status",
        path: ["stalenessReason"],
      });
    }
  });
const transactionFields = {
  id: z.string(),
  actorId: z.string(),
  actorType: z.enum(["human", "agent", "system"]),
  occurredAt: z.string(),
  expectedRevision: revision.optional(),
  reason: z.string().optional(),
  revertsTransactionId: z.string().optional(),
  baseRevision: revision,
  committedRevision: z.number().int().positive(),
  events: z.array(jsonObject),
};
export const transactionOutputSchema = z.union([
  z
    .object({
      ...transactionFields,
      commandChecksum: z.string(),
      chainChecksum: z.string(),
    })
    .strict(),
  z
    .object({
      ...transactionFields,
      view: z.literal("scenario-transaction"),
      integrity: z.literal("redacted"),
      scenarioId: z.string(),
    })
    .strict(),
]);

export const errorOutputSchema = z
  .object({
    code: z.enum([
      "authorization_denied",
      "tool_unavailable",
      "revision_conflict",
      "idempotency_conflict",
      "lock_contention",
      "not_found",
      "dependency_conflict",
      "validation_failed",
      "scenario_required",
      "commit_outcome_unknown",
      "io_error",
      "network_error",
      "internal_error",
    ]),
    message: z.string(),
    retryable: z.boolean(),
    reasons: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("project_not_yet_created") }).strict(),
          z.object({ kind: z.literal("read_write_required") }).strict(),
          z
            .object({
              kind: z.literal("missing_feature_groups"),
              missing: z.array(z.enum(FEATURE_GROUPS)),
            })
            .strict(),
          z.object({ kind: z.literal("not_supported_by_server") }).strict(),
          z.object({ kind: z.literal("out_of_connection_scope") }).strict(),
          z.object({ kind: z.literal("create_or_clone_scenario") }).strict(),
          z
            .object({
              kind: z.literal("explicit_baseline_required"),
              scenario_ref: z.literal("baseline"),
            })
            .strict(),
          z
            .object({
              kind: z.literal("owned_scenario_required"),
              actor_id: z.string().min(1),
            })
            .strict(),
          z.object({ kind: z.literal("unscoped_connection_required") }).strict(),
        ]),
      )
      .min(1)
      .optional(),
    current_revision: revision.optional(),
    required_feature: z.enum(FEATURE_GROUPS).optional(),
    authorization_scope: z.enum(["feature", "read_only", "project", "scenario"]).optional(),
    field_issues: z.array(z.object({ path: z.string(), message: z.string() }).strict()).optional(),
  })
  .strict();

const reversalArgumentsOutputSchema = z
  .object({
    transaction_id: z.string().min(1),
    expected_revision: revision,
    idempotency_key: z.string().min(1),
    reason: z.string().min(1),
  })
  .strict();

export const writeResultOutputSchema = z
  .object({
    transaction: transactionOutputSchema,
    committed_revision: revision,
    current_revision: revision,
    idempotent_replay: z.boolean(),
    affected_entity_versions: z.array(
      z
        .object({
          entity_type: z.enum([
            "project",
            "scenario",
            "site",
            "equipment",
            "device",
            "interface",
            "ipPrefix",
            "ipAddress",
            "rfLink",
            "rfDesign",
            "rfCalculation",
            "attachment",
            "pmpEvaluation",
          ]),
          entity_id: z.string().min(1),
          version: revision,
        })
        .strict(),
    ),
    warnings: z.array(z.string()),
    reversal: z
      .object({
        tool: z.literal("revert_transaction"),
        arguments: reversalArgumentsOutputSchema,
        effects: z
          .array(
            z
              .object({
                entity_type: z.string(),
                entity_id: z.string(),
                reversal_action: z.enum(["delete_created", "restore_previous"]),
              })
              .strict(),
          )
          .optional(),
      })
      .strict(),
    materialized_clone: jsonObject.optional(),
    pattern_preview: z.json().optional(),
    applied_import: jsonObject.optional(),
    /** Present when an edit to a shared equipment binding was copied into one scenario. */
    copy_on_write: jsonObject.optional(),
  })
  .strict();

const rfCalculationWriteResultOutputSchema = writeResultOutputSchema.extend({
  calculation: rfCalculationOutputSchema,
});

const namedRevisionOutputSchema = z
  .object({
    id: z.string().regex(/^revision:sha256:[0-9a-f]{64}$/u),
    name: z.string().min(1),
    description: z.string().optional(),
    projectRevision: revision,
    stateChecksum: z.string().min(1),
    historyChecksum: z.string().min(1),
    scenarioId: z.string().min(1).optional(),
    scenarioChecksum: z.string().min(1).optional(),
    previousMarkerId: z.string().min(1).optional(),
    actorId: z.string().min(1),
    actorType: z.enum(["human", "agent", "system"]),
    createdAt: z.string().min(1),
  })
  .strict()
  .refine(
    (marker) => (marker.scenarioId === undefined) === (marker.scenarioChecksum === undefined),
    "a scenario-scoped marker must bind its scenario projection checksum",
  );

const revisionDiffOutputSchema = z
  .object({
    leftRevision: revision,
    rightRevision: revision,
    scenarioId: z.string().min(1).optional(),
    changes: z.array(
      z
        .object({
          entityType: z.string().min(1),
          entityId: z.string().min(1),
          kind: z.enum(["created", "updated", "deleted"]),
          beforeChecksum: z.string().min(1).optional(),
          afterChecksum: z.string().min(1).optional(),
          changedPaths: z.array(z.string()),
          pathsTruncated: z.boolean(),
        })
        .strict(),
    ),
    /** Counts always describe every change, even when `changes` is bounded. */
    counts: z
      .object({
        created: z.number().int().nonnegative(),
        updated: z.number().int().nonnegative(),
        deleted: z.number().int().nonnegative(),
      })
      .strict(),
    truncated: z.boolean(),
  })
  .strict();

const restoreScenarioWriteResultOutputSchema = writeResultOutputSchema.extend({
  restored_from: z
    .object({
      named_revision: namedRevisionOutputSchema,
      source_scenario_id: z.string().min(1),
      /** Rewritten identifiers per cloned collection. Restore never reuses a source entity id. */
      id_map: z
        .object({
          scenarioId: z.string().min(1),
          sites: z.record(z.string(), z.string()),
          devices: z.record(z.string(), z.string()),
          interfaces: z.record(z.string(), z.string()),
          ipPrefixes: z.record(z.string(), z.string()),
          ipAddresses: z.record(z.string(), z.string()),
          rfLinks: z.record(z.string(), z.string()),
        })
        .strict(),
      omitted_evidence: z.array(jsonObject),
      /** Restore materializes a new scenario; it never inherits and never moves the head. */
      inheritance: z.literal("none"),
      head_reset: z.literal(false),
    })
    .strict(),
});

const rfCalculationWriteTools = new Set<PlannerToolName>([
  "calculate_and_persist_scalar_link_budget",
  "calculate_and_persist_stored_link_fspl",
  "calculate_itm_point_to_point",
  "calculate_gaseous_attenuation",
  "calculate_rain_attenuation",
  "calculate_propagation_outage",
  "calculate_multipath_outage",
  "calculate_average_terrain_diffraction",
  "calculate_terrestrial_clutter",
]);

const entityListSchema = (key: string) =>
  z
    .object({
      [key]: z.array(entityOutputSchema),
      count: z.number().int().nonnegative(),
      revision,
    })
    .strict();

const entityGetSchema = (key: string) => z.object({ [key]: entityOutputSchema, revision }).strict();

const reportOutputSchema = z
  .object({
    report: jsonObject,
    revision,
    scenario_ref: z.string().nullable(),
    csv: z
      .object({
        media_type: z.literal("text/csv; charset=utf-8"),
        filename: z.string(),
        sha256: z.string(),
        byte_length: z.number().int().nonnegative(),
        content: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();

const datasetProductOutputSchema = z
  .object({
    sourceId: z.string().min(1),
    title: z.string().min(1),
    format: z.literal("GeoTIFF"),
    downloadUrl: z.string().url(),
    sizeBytes: z.number().int().positive(),
    lastUpdated: z.string(),
    boundingBox: z
      .object({
        minimumLongitude: z.number(),
        minimumLatitude: z.number(),
        maximumLongitude: z.number(),
        maximumLatitude: z.number(),
      })
      .strict(),
  })
  .strict();

const datasetCacheOperationOutputSchema = z
  .object({
    cache_directory: z.string(),
    policy_path: z.string(),
    snapshot: z.json(),
    declared_bytes: z.number().int().positive(),
    source_semantics: z.literal("opaque-geotiff-bytes"),
    engineering_ready: z.literal(false),
    size_reconciled: z.boolean(),
    size_source: z.enum(["provider-declared", "download-host"]),
    authoritative_bytes: z.number().int().positive().optional(),
    provider_size_corrected: z.boolean().optional(),
    reconciliation_error: z.string().optional(),
    warnings: z.array(z.string()).optional(),
    limitations: z.array(z.string()).optional(),
  })
  .strict();

const outputSchemas = {
  lookup_climate_grid: z
    .object({
      status: z.enum(["calculated", "missing-data"]),
      lookup: jsonObject,
      model_inputs: jsonObject,
      input_provenance: z.array(jsonObject),
      warnings: z.array(z.string()),
    })
    .strict(),
  create_project: z
    .object({
      project: jsonObject,
      revision: z.literal(0),
      format_version: z.number().int().positive(),
      schema_version: z.number().int().positive(),
    })
    .strict(),
  validate_project: z
    .object({
      valid: z.literal(true),
      project: jsonObject,
      revision,
      transactions: z.number().int().nonnegative(),
      checksum: z.string(),
      format_version: z.number().int().positive(),
      schema_version: z.number().int().positive(),
    })
    .strict(),
  get_diagnostics: z
    .object({
      ok: z.literal(true),
      cli_version: z.string(),
      node: z.string(),
      platform: z.string(),
      architecture: z.string(),
      cwd: z.string(),
      fetch_available: z.boolean(),
      native_itm: jsonObject.optional(),
      dataset_helper_available: z.boolean(),
      dataset_helper_path: z.string(),
      cloud: z
        .object({
          server: z.string().nullable(),
          credential_file: z.string(),
          credential_file_permissions_safe: z.boolean().nullable(),
          credentials_exist: z.boolean(),
          expires_at: z.string().nullable(),
          expired: z.boolean().nullable(),
        })
        .strict(),
      project: z
        .object({
          valid: z.literal(true),
          project: jsonObject,
          revision,
          transactions: z.number().int().nonnegative(),
          checksum: z.string(),
          format_version: z.number().int().positive(),
          schema_version: z.number().int().positive(),
        })
        .strict()
        .nullable(),
    })
    .strict(),
  acquire_terrain_profile: z
    .object({
      content: z
        .string()
        .min(1)
        .max(5 * 1024 * 1024),
      profile_id: z.string().min(1),
      link_id: z.string().min(1),
      sample_count: z.number().int().positive(),
      missing_sample_count: z.literal(0),
      endpoint: z.string().url(),
      duration_ms: z.number().int().nonnegative(),
      byte_length: z.number().int().positive(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/u),
    })
    .strict(),
  list_datasets: z
    .object({
      datasets: z.array(z.json()),
      count: z.number().int().nonnegative(),
      download_status: z.enum(["available", "native-helper-missing"]),
      cache_operations: z.array(z.enum(["download", "status", "discard"])),
      limitation: z.string().min(1),
    })
    .strict(),
  discover_datasets: z
    .object({
      providerId: z.literal("usgs-tnmaccess"),
      serviceVersion: z.literal("v1"),
      endpoint: z.string().url(),
      dataset: z.enum(["1-arc-second", "1/3-arc-second"]),
      retrievedAt: z.string(),
      responseSha256: z.string().regex(/^[a-f0-9]{64}$/u),
      totalMatches: z.number().int().nonnegative(),
      returnedMatches: z.number().int().nonnegative(),
      returnedBytes: z.number().int().nonnegative(),
      products: z.array(datasetProductOutputSchema),
      warnings: z.array(z.string()),
    })
    .strict(),
  download_dataset: datasetCacheOperationOutputSchema,
  dataset_status: datasetCacheOperationOutputSchema,
  dataset_inventory: z
    .object({
      cache_directory: z.string(),
      inventory: z.json(),
      destination_policy: z.literal("managed-application-cache"),
      provider_contacted: z.literal(false),
      source_semantics: z.literal("opaque-geotiff-bytes"),
      engineering_ready: z.literal(false),
    })
    .strict(),
  discard_dataset: z
    .object({
      cache_directory: z.string(),
      policy_path: z.string(),
      outcome: z.json(),
      declared_bytes: z.number().int().positive(),
      size_reconciled: z.boolean(),
      size_source: z.enum(["provider-declared", "download-host"]),
      cache_state: z.enum(["determined", "partially-determined", "undetermined"]),
      authoritative_bytes: z.number().int().positive().optional(),
      provider_size_corrected: z.boolean().optional(),
      reconciliation_error: z.string().optional(),
      warnings: z.array(z.string()).optional(),
      limitations: z.array(z.string()).optional(),
    })
    .strict(),
  get_project: z
    .object({
      project: jsonObject,
      scenarios: z.array(entityOutputSchema),
      base_scenario_ids: z.array(z.string()).optional(),
      scenario_inheritance: z.literal("none").optional(),
      revision,
      checksum: z.string(),
      entity_counts: z.record(z.string(), z.number().int().nonnegative()),
      scope: z
        .object({
          read_only: z.boolean(),
          scenario_ref: z.string().nullable(),
          scenario_mode: z.literal("branch").nullable(),
          features: z.array(z.enum(FEATURE_GROUPS)),
        })
        .strict(),
    })
    .strict(),
  export_project_package: z
    .object({
      media_type: z.string(),
      filename: z.string(),
      sha256: z.string(),
      byte_length: z.number().int().nonnegative(),
      content_included: z.boolean(),
      content: z.string().optional(),
      content_encoding: z.literal("base64").optional(),
      round_trip_validation: z
        .object({
          status: z.literal("verified"),
          parser: z.enum([
            "project-core/importProjectJson",
            "json/scenario-snapshot-v1",
            "import-core/previewLppMigration",
            "import-core/inspectGeoJson",
            "import-core/previewKmlMigration",
          ]),
          json_parse: z.boolean(),
          content_identity: z.literal(true),
          portable_integrity: z.literal(true),
          deterministic_round_trip: z.literal(true),
          reopened_revision: z.number().int().nonnegative(),
          reopened_state_checksum: z.string(),
        })
        .strict(),
      export_scope: z.enum(["complete-project", "scenario-snapshot"]),
      scenario_ref: z.string().nullable(),
      history_included: z.boolean(),
    })
    .strict(),
  list_transactions: z
    .object({
      transactions: z.array(transactionOutputSchema),
      offset: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
      total: z.number().int().nonnegative(),
      revision,
    })
    .strict(),
  get_transaction: z.object({ transaction: transactionOutputSchema, revision }).strict(),
  list_named_revisions: z
    .object({
      named_revisions: z.array(namedRevisionOutputSchema),
      offset: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
      total: z.number().int().nonnegative(),
      revision,
    })
    .strict(),
  get_named_revision: z.object({ named_revision: namedRevisionOutputSchema, revision }).strict(),
  compare_revisions: z
    .object({
      diff: revisionDiffOutputSchema,
      revision,
      semantics: z.literal("bounded-structural-revision-diff"),
    })
    .strict(),
  compare_named_revisions: z
    .object({
      diff: revisionDiffOutputSchema,
      revision,
      semantics: z.literal("bounded-structural-named-revision-diff"),
    })
    .strict(),
  list_scenarios: z
    .object({ scenarios: z.array(jsonObject), count: z.number().int().nonnegative(), revision })
    .strict(),
  get_scenario: z
    .object({
      summary: jsonObject,
      state: jsonObject.optional(),
      scenario_id: z.string().optional(),
      base_scenario_ids: z.array(z.string()).optional(),
      inheritance: z.literal("none").optional(),
      revision,
    })
    .strict(),
  preview_scenario_merge: z.object({ preview: jsonObject, revision }).strict(),
  compare_scenarios: z
    .object({ comparison: jsonObject, records: jsonObject, revision, limitation: z.string() })
    .strict(),
  list_pmp_evaluations: z
    .object({ evaluations: z.array(z.record(z.string(), z.unknown())), revision })
    .strict(),
  get_pmp_evaluation: z
    .object({ evaluation: z.record(z.string(), z.unknown()), current: z.boolean(), revision })
    .strict(),
  list_rf_calculations: z
    .object({
      calculations: z.array(rfCalculationOutputSchema),
      count: z.number().int().nonnegative(),
      revision,
    })
    .strict(),
  get_rf_calculation: z.object({ calculation: rfCalculationOutputSchema, revision }).strict(),
  analyze_terrain_package: z
    .object({
      profile: jsonObject,
      package_handle: z.string().regex(/^[0-9a-f]{64}$/u),
      analysis: jsonObject,
      revision,
    })
    .strict(),
  sweep_terrain_heights: z
    .object({
      profile: z
        .object({
          id: z.string(),
          link_id: z.string(),
          sample_count: z.number().int().min(2).max(4096),
          spacing_m: z.number().positive(),
          payload_sha256: z.string().regex(/^[0-9a-f]{64}$/u),
        })
        .strict(),
      package_handle: z.string().regex(/^[0-9a-f]{64}$/u),
      sweep: z
        .object({
          value: z
            .object({
              path_distance_meters: z.number().positive(),
              pairs: z
                .array(
                  z
                    .object({
                      transmitter_height_meters_agl: z.number(),
                      receiver_height_meters_agl: z.number(),
                      line_of_sight_clear: z.boolean(),
                      meets_required_fresnel_clearance: z.boolean(),
                      minimum_fresnel_clearance_ratio: z.number().nullable(),
                      maximum_clearance_deficit_meters: z.number().nonnegative(),
                      critical_point_index: z.number().int().nonnegative().nullable(),
                      diffraction: jsonObject,
                      received_power_dbm: z.number().nullable(),
                      fade_margin_db: z.number().nullable(),
                      warnings: z.array(jsonObject),
                    })
                    .strict(),
                )
                .max(1024),
              recommendation: z
                .object({
                  transmitter_height_meters_agl: z.number(),
                  receiver_height_meters_agl: z.number(),
                })
                .strict()
                .nullable(),
            })
            .strict(),
          calculation: jsonObject,
          provenance: z.array(jsonObject),
          warnings: z.array(jsonObject),
        })
        .strict(),
      limitation: z.string().min(1),
      missing_inputs: z.array(z.string()),
      revision,
    })
    .strict(),
  evaluate_coverage: z
    .object({
      coverage: z
        .object({
          value: z
            .object({
              pair_count: z.number().int().nonnegative().max(100000),
              covered_subscriber_count: z.number().int().nonnegative(),
              total_subscriber_count: z.number().int().positive().max(4096),
              per_candidate: z.array(jsonObject).max(64),
              per_subscriber: z.array(jsonObject).max(4096),
              selection: z.array(jsonObject).max(64),
              pairs: z.array(jsonObject).max(10000).optional(),
            })
            .strict(),
          calculation: jsonObject,
          provenance: z.array(jsonObject),
          warnings: z.array(jsonObject),
        })
        .strict(),
      limitation: z.string().min(1),
      missing_inputs: z.array(z.string()),
      revision,
    })
    .strict(),
  calculate_stored_rf_link: z
    .object({
      rf_link: entityOutputSchema,
      from_site: jsonObject,
      to_site: jsonObject,
      geodesic: jsonObject,
      free_space_path_loss: jsonObject,
      link_budget: z.null(),
      availability: z.null(),
      missing_inputs: z.array(z.string()),
      revision,
      limitation: z.string(),
    })
    .strict(),
  get_itm_engine_capability: z
    .object({
      available: z.boolean(),
      runtime: z.literal("native-helper"),
      platform: z.string(),
      model: jsonObject,
      reason: z.string().optional(),
    })
    .strict(),
  calculate_link: z
    .object({
      from_site: jsonObject,
      to_site: jsonObject,
      frequency_mhz: z.number(),
      geodesic: jsonObject,
      free_space_path_loss: jsonObject,
      link_budget: jsonObject,
      revision,
      limitation: z.string(),
    })
    .strict(),
  list_manufacturer_placeholders: z
    .object({
      manufacturers: z.array(jsonObject),
      count: z.number().int().nonnegative(),
      revision,
      notice: z.string(),
    })
    .strict(),
  validate_equipment_record: z
    .object({
      equipment_id: z.string(),
      status: z.string(),
      valid: z.boolean(),
      diagnostics: z.array(z.json()),
      revision,
    })
    .strict(),
} as const;

const entityLists = new Map<PlannerToolName, string>([
  ["list_attachments", "attachments"],
  ["list_sites", "sites"],
  ["list_devices", "devices"],
  ["list_interfaces", "interfaces"],
  ["list_ip_prefixes", "ip_prefixes"],
  ["list_ip_addresses", "ip_addresses"],
  ["list_rf_links", "rf_links"],
  ["list_rf_designs", "designs"],
  ["list_rf_calculations", "calculations"],
  ["list_equipment", "equipment"],
]);
const entityGets = new Map<PlannerToolName, string>([
  ["get_site", "site"],
  ["get_device", "device"],
  ["get_interface", "interface"],
  ["get_ip_prefix", "ip_prefix"],
  ["get_ip_address", "ip_address"],
  ["get_rf_link", "rf_link"],
  ["get_rf_design", "design"],
  ["get_rf_calculation", "calculation"],
  ["get_equipment", "equipment"],
]);

const attachmentGetOutputSchema = z
  .object({
    attachment: entityOutputSchema,
    source: z.object({ encoding: z.literal("base64"), content: z.string() }).strict(),
    revision,
  })
  .strict();

const importDiagnosticOutputSchema = z
  .object({
    severity: z.enum(["error", "warning"]),
    code: z.string(),
    message: z.string(),
    recordIndex: z.number().int().nonnegative().optional(),
    sourceLine: z.number().int().positive().optional(),
    field: z.string().optional(),
  })
  .strict();
const importInspectionOutputSchema = z
  .object({
    format: z.enum(["csv", "geojson", "kml", "kmz", "lpp"]),
    parserVersion: z.string(),
    source: jsonObject,
    accepted: z.boolean(),
    recordCount: z.number().int().nonnegative(),
    detectedFields: z.array(z.string()),
    diagnostics: z.array(importDiagnosticOutputSchema),
    diagnosticsTruncated: z.boolean(),
    delimiter: z.literal(",").optional(),
    hasUtf8Bom: z.boolean().optional(),
    geometryTypes: z.array(z.string()).optional(),
    sha256: z.string(),
    byte_length: z.number().int().nonnegative(),
    detected_schema: jsonObject,
    normalized_records: z.array(z.json()),
    normalization_notice: z.string(),
    warnings: z.array(z.string()),
  })
  .strict();
const importPreviewOutputSchema = z
  .object({
    format: z.enum(["csv", "geojson", "kml", "kmz", "lpp"]),
    parserVersion: z.string(),
    normalizationVersion: z.string(),
    source: jsonObject,
    mapping: jsonObject,
    accepted: z.boolean(),
    records: z.array(jsonObject),
    diagnostics: z.array(importDiagnosticOutputSchema),
    diagnosticsTruncated: z.boolean(),
    statistics: jsonObject,
    sha256: z.string(),
    byte_length: z.number().int().nonnegative(),
    detected_schema: jsonObject,
    normalized_records: z.array(jsonObject),
    base_revision: revision,
    target_scenario_ref: z.string().nullable(),
    applicable: z.boolean(),
    application_issues: z.array(z.string()),
    capability_warning: z.string().nullable(),
    warnings: z.array(z.string()),
    // Emitted only for a link mapping, which no earlier client could request: before link
    // application existed, a link mapping was rejected outright. Optional rather than always
    // present, so every response an earlier client can still produce is byte-for-byte unchanged.
    link_resolution: z
      .array(
        z
          .object({
            externalKey: z.string(),
            name: z.string(),
            endpointSiteIds: z.tuple([z.string(), z.string()]).optional(),
            resolvedInputs: z.array(z.string()),
            unresolvedInputs: z.array(
              z
                .object({
                  path: z.string(),
                  reason: z.string(),
                  sourceValue: z.string().optional(),
                })
                .strict(),
            ),
            issues: z.array(z.string()),
          })
          .strict(),
      )
      .optional(),
    link_resolution_notice: z.string().optional(),
  })
  .strict();
const catalogPreviewOutputSchema = z
  .object({
    accepted: z.boolean(),
    points: z.array(jsonObject),
    diagnostics: z.array(z.json()),
    detectedColumns: z.array(z.string()),
    source_sha256: z.string(),
    parser_version: z.string(),
    catalog_schema_version: z.string(),
    revision,
    mutation: z.literal(false),
  })
  .strict();
const catalogPinOutputSchema = z
  .object({
    schemaVersion: z.string(),
    recordType: z.string(),
    recordId: z.string(),
    revision,
  })
  .strict();
const radioPerformanceRowOutputSchema = z
  .object({
    channelWidthHz: z.number(),
    modulation: z.string(),
    receiverSensitivityDbm: z.number(),
    capacityMbps: z.number().optional(),
    transmitPowerDbm: z.number().optional(),
    centerFrequencyHz: z.number().optional(),
  })
  .strict();
const radioSelectionOutputSchema = z
  .object({
    candidates: z.array(
      z
        .object({
          productPin: catalogPinOutputSchema,
          manufacturerId: z.string(),
          model: z.string(),
          regulatoryVariantPin: catalogPinOutputSchema.optional(),
          bestRow: radioPerformanceRowOutputSchema.optional(),
          capacityKnown: z.boolean(),
          warnings: z.array(z.string()),
        })
        .strict(),
    ),
    excluded: z.array(
      z
        .object({
          productPin: catalogPinOutputSchema,
          model: z.string(),
          reasons: z.array(z.string()),
        })
        .strict(),
    ),
  })
  .strict();

export function outputSchemaForTool(tool: PlannerToolName): z.ZodObject {
  if (rfCalculationWriteTools.has(tool)) return rfCalculationWriteResultOutputSchema;
  if (tool === "restore_scenario_from_revision") return restoreScenarioWriteResultOutputSchema;
  if (tool === "get_attachment") return attachmentGetOutputSchema;
  if (tool in MUTATING_TOOL_EFFECT_FEATURES) return writeResultOutputSchema;
  const direct = outputSchemas[tool as keyof typeof outputSchemas];
  if (direct) return direct;
  const listKey = entityLists.get(tool);
  if (listKey) return entityListSchema(listKey);
  const getKey = entityGets.get(tool);
  if (getKey) return entityGetSchema(getKey);
  if (tool === "generate_ptp_assessment")
    return reportOutputSchema.extend({
      markdown: z
        .object({
          media_type: z.literal("text/markdown; charset=utf-8"),
          filename: z.string(),
          sha256: z.string(),
          byte_length: z.number().int().nonnegative(),
          content: z.string(),
        })
        .strict()
        .optional(),
    });
  if (reportTools.has(tool)) return reportOutputSchema;
  if (tool === "inspect_import") return importInspectionOutputSchema;
  if (tool === "preview_import") return importPreviewOutputSchema;
  if (tool === "preview_antenna_pattern") return catalogPreviewOutputSchema;
  if (tool === "select_radios") return radioSelectionOutputSchema;
  throw new Error(`Tool '${tool}' has no output-schema contract`);
}

/** MCP clients also validate structured error content against the declared output schema. */
export function protocolOutputSchemaForTool(tool: PlannerToolName): z.ZodObject {
  const success = outputSchemaForTool(tool);
  return success
    .partial()
    .extend({
      code: errorOutputSchema.shape.code.optional(),
      message: errorOutputSchema.shape.message.optional(),
      retryable: errorOutputSchema.shape.retryable.optional(),
      reasons: errorOutputSchema.shape.reasons,
      current_revision: errorOutputSchema.shape.current_revision,
      required_feature: errorOutputSchema.shape.required_feature,
      authorization_scope: errorOutputSchema.shape.authorization_scope,
      field_issues: errorOutputSchema.shape.field_issues,
    })
    .strict()
    .superRefine((value, context) => {
      const parsed =
        "code" in value ? errorOutputSchema.safeParse(value) : success.safeParse(value);
      if (parsed.success) return;
      for (const issue of parsed.error.issues) {
        context.addIssue({ code: "custom", message: issue.message, path: issue.path });
      }
    });
}
