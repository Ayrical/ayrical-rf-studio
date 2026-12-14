import type { PlannerContractMcpServer } from "./contract-server.js";
import type { PlannerMcpService } from "./service.js";
import { PLANNER_SERVICE_INPUT_SHAPES as INPUTS } from "./service-input-contracts.js";

interface RegistrationContext {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
}

import { compactEquipmentPatch, compactSources, toolResult } from "./server-support.js";
export function registerCatalogTools({ server, service }: RegistrationContext): void {
  server.registerTool(
    "select_radios",
    {
      description:
        "Rank synthetic demonstration radios by path requirements. Returns simulated candidates and exclusion reasons. Use verified equipment data for real designs.",
      inputSchema: INPUTS.selectRadios,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.selectRadios(input)),
  );
  server.registerTool(
    "list_manufacturer_placeholders",
    {
      description: "List the fictional manufacturer used in the synthetic demonstration catalog.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(await service.listManufacturerPlaceholders()),
  );
  server.registerTool(
    "list_equipment",
    {
      description: "List vendor-neutral equipment catalog records in the scoped project.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(await service.listEquipment()),
  );
  server.registerTool(
    "get_equipment",
    {
      description: "Get one equipment record including versioned catalog metadata.",
      inputSchema: INPUTS.getEquipment,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getEquipment(input)),
  );
  server.registerTool(
    "validate_equipment_record",
    {
      description:
        "Validate source provenance and the versioned vendor-neutral catalog record without mutation.",
      inputSchema: INPUTS.validateEquipmentRecord,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.validateEquipmentRecord(input)),
  );
  server.registerTool(
    "preview_antenna_pattern",
    {
      description:
        "Parse an explicit-unit CSV/JSON antenna pattern and return all normalized points and diagnostics without mutation.",
      inputSchema: INPUTS.previewAntennaPattern,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.previewAntennaPattern(input)),
  );

  server.registerTool(
    "create_equipment_draft",
    {
      description:
        "Create a sourced vendor-neutral equipment draft in one reversible transaction. A brand-new draft is not yet referenced by a scenario, so branch mode refuses it as orphan equipment; reconnect unscoped to create the draft.",
      inputSchema: INPUTS.createEquipmentDraft,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(
        await service.createEquipmentDraft({
          ...input,
          equipment: { ...input.equipment, sources: compactSources(input.equipment.sources) },
        }),
      ),
  );
  server.registerTool(
    "update_equipment_draft",
    {
      description:
        "Update a draft equipment record without bypassing provenance validation. A record several scenarios depend on is immutable: name the scenario with scenario_ref to copy it into that scenario (which also requires the topology feature), otherwise the edit is refused. In branch mode, scenario_ref must name a non-baseline scenario created by the connection actor.",
      inputSchema: INPUTS.updateEquipmentDraft,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) =>
      toolResult(
        await service.updateEquipmentDraft({
          ...input,
          patch: compactEquipmentPatch(input.patch),
        }),
      ),
  );
  server.registerTool(
    "import_antenna_pattern",
    {
      description:
        "Parse and validate an explicit-unit CSV/JSON antenna pattern, then atomically apply only a clean preview to a draft. Full cut data remains in versioned metadata. A record several scenarios depend on is immutable: name the scenario with scenario_ref to copy it into that scenario, otherwise the import is refused. In branch mode, scenario_ref must name a non-baseline scenario created by the connection actor.",
      inputSchema: INPUTS.importAntennaPattern,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.importAntennaPattern(input)),
  );
  server.registerTool(
    "transition_equipment_record",
    {
      description:
        "Advance exactly one lifecycle step after validation; publishing therefore requires prior validated and reviewed transitions. Branch mode refuses a transition when the equipment is orphaned or shared because the change is not contained inside one actor-owned scenario.",
      inputSchema: INPUTS.transitionEquipmentRecord,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.transitionEquipmentRecord(input)),
  );
}
