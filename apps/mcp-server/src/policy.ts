import type { EntityType } from "@ayrical-rf/project-core";

export const FEATURE_GROUPS = [
  "projects",
  "topology",
  "rf",
  "history",
  "imports",
  "catalog",
  "reports",
  "datasets",
  "attachments",
] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number];

export const MUTATING_TOOL_EFFECT_FEATURES = {
  create_scenario: ["projects"],
  merge_scenario: ["projects", "topology", "rf"],
  clone_scenario: ["projects", "topology", "rf"],
  update_scenario: ["projects"],
  archive_scenario: ["projects"],
  create_site: ["topology"],
  update_site: ["topology", "rf"],
  delete_site: ["topology"],
  create_device: ["topology"],
  update_device: ["topology", "rf"],
  delete_device: ["topology", "rf"],
  create_interface: ["topology"],
  update_interface: ["topology"],
  delete_interface: ["topology"],
  create_ip_prefix: ["topology"],
  update_ip_prefix: ["topology"],
  delete_ip_prefix: ["topology"],
  create_ip_address: ["topology"],
  update_ip_address: ["topology"],
  delete_ip_address: ["topology"],
  create_rf_link: ["rf"],
  update_rf_link: ["rf"],
  delete_rf_link: ["rf"],
  create_rf_design: ["rf"],
  update_rf_design: ["rf"],
  calculate_and_persist_scalar_link_budget: ["rf"],
  calculate_and_persist_stored_link_fspl: ["rf"],
  evaluate_pmp_sector: ["rf"],
  calculate_itm_point_to_point: ["rf"],
  calculate_gaseous_attenuation: ["rf"],
  calculate_rain_attenuation: ["rf"],
  calculate_propagation_outage: ["rf"],
  calculate_multipath_outage: ["rf"],
  calculate_average_terrain_diffraction: ["rf"],
  calculate_terrestrial_clutter: ["rf"],
  apply_import: ["imports", "topology"],
  import_project_package: ["imports", "projects", "topology", "rf", "catalog"],
  create_equipment_draft: ["catalog"],
  update_equipment_draft: ["catalog", "rf"],
  import_antenna_pattern: ["catalog", "rf"],
  transition_equipment_record: ["catalog", "rf"],
  revert_transaction: ["history"],
  create_named_revision: ["history", "projects"],
  restore_scenario_from_revision: ["history", "projects", "topology", "rf"],
  add_attachment: ["attachments"],
} as const satisfies Record<string, readonly FeatureGroup[]>;

/**
 * Genesis mutates one exclusively new file but has no transaction or write envelope. Keep it out of
 * MUTATING_TOOL_EFFECT_FEATURES so registration never advertises transaction effect metadata or a
 * history requirement for the format's deliberate revision-zero exception.
 */
export const GENESIS_MUTATING_TOOLS = ["create_project"] as const;

/**
 * Legacy write-path effect keys retained verbatim.
 *
 * `PlannerMcpService.createNamedRevision` passes `name_revision` to the write runtime, and that
 * string is hashed into the derived transaction ID alongside the idempotency key. The CLI already
 * routes `history revision create` through this service, so renaming the key to match the new
 * `create_named_revision` tool would change derived IDs and turn a cross-version idempotent retry
 * into an `idempotency_conflict`. The tool name lives in MUTATING_TOOL_EFFECT_FEATURES; this key
 * keeps the on-disk identity stable. Both resolve to the same effect features.
 */
export const APPLICATION_MUTATION_EFFECT_FEATURES = {
  name_revision: ["history", "projects"],
  /**
   * CLI-only surface: MCP deliberately does not advertise destructive attachment removal (#413),
   * but `PlannerMcpService.removeAttachment` still stamps this effect key into transactions.
   */
  remove_attachment: ["attachments"],
} as const satisfies Record<string, readonly FeatureGroup[]>;

export type MutatingToolName = keyof typeof MUTATING_TOOL_EFFECT_FEATURES;

export function effectFeaturesForMutatingTool(tool: string): readonly FeatureGroup[] {
  if (tool in MUTATING_TOOL_EFFECT_FEATURES) {
    return MUTATING_TOOL_EFFECT_FEATURES[tool as MutatingToolName];
  }
  if (tool in APPLICATION_MUTATION_EFFECT_FEATURES) {
    return APPLICATION_MUTATION_EFFECT_FEATURES[
      tool as keyof typeof APPLICATION_MUTATION_EFFECT_FEATURES
    ];
  }
  throw new Error(`Mutating tool '${tool}' has no declared effect-feature contract`);
}

export function featureForEntityType(entityType: EntityType): FeatureGroup {
  switch (entityType) {
    case "scenario":
      return "projects";
    case "equipment":
      return "catalog";
    case "rfDesign":
    case "rfCalculation":
    case "pmpEvaluation":
    case "rfLink":
      return "rf";
    case "attachment":
      return "attachments";
    case "site":
    case "device":
    case "interface":
    case "ipPrefix":
    case "ipAddress":
      return "topology";
  }
}

export interface ConnectionScope {
  /** Immutable audit identity supplied by the desktop capability or local CLI. */
  actorId: string;
  readOnly: boolean;
  features: ReadonlySet<FeatureGroup>;
  scenarioMode?: "branch";
  scenarioRef?: string;
  projectRef?: string;
}

export class AuthorizationError extends Error {
  readonly requiredFeature: FeatureGroup | undefined;
  readonly authorizationScope: "feature" | "read_only" | "project" | "scenario" | undefined;

  constructor(
    message: string,
    options: {
      requiredFeature?: FeatureGroup;
      authorizationScope?: "feature" | "read_only" | "project" | "scenario";
    } = {},
  ) {
    super(message);
    this.name = "AuthorizationError";
    this.requiredFeature = options.requiredFeature;
    this.authorizationScope = options.authorizationScope;
  }
}

export function assertAuthorized(
  scope: ConnectionScope,
  feature: FeatureGroup,
  mutation: boolean,
): void {
  if (!scope.features.has(feature)) {
    throw new AuthorizationError(`Feature group '${feature}' is disabled for this connection`, {
      requiredFeature: feature,
      authorizationScope: "feature",
    });
  }
  if (mutation && scope.readOnly) {
    throw new AuthorizationError("This connection is read-only", {
      authorizationScope: "read_only",
    });
  }
}

export function assertProjectScope(scope: ConnectionScope, actualProjectId: string): void {
  if (scope.projectRef !== undefined && scope.projectRef !== actualProjectId) {
    throw new AuthorizationError(
      `Connection is scoped to project '${scope.projectRef}', not '${actualProjectId}'`,
      { authorizationScope: "project" },
    );
  }
}

export function scopedScenario(scope: ConnectionScope, requested?: string): string | undefined {
  if (scope.scenarioRef === undefined) return requested;
  if (requested !== undefined && requested !== scope.scenarioRef) {
    throw new AuthorizationError(
      `Connection is scoped to scenario '${scope.scenarioRef}', not '${requested}'`,
      { authorizationScope: "scenario" },
    );
  }
  return scope.scenarioRef;
}
