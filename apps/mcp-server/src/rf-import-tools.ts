import type { PlannerContractMcpServer } from "./contract-server.js";
import type { PlannerMcpService } from "./service.js";
import { PLANNER_SERVICE_INPUT_SHAPES as INPUTS } from "./service-input-contracts.js";
import type { ImportApplication } from "./service-types.js";

interface RegistrationContext {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
  terrainOperationsAvailable?: boolean;
}

function compactImportApplication(value: Record<string, unknown>): ImportApplication {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined),
  ) as ImportApplication;
}

import { compactMapping, toolResult } from "./server-support.js";

export function registerRfAndImportTools({
  server,
  service,
  terrainOperationsAvailable = true,
}: RegistrationContext): void {
  server.registerTool(
    "list_pmp_evaluations",
    {
      description:
        "List retained first-class PMP evaluations and current/stale status within scenario scope.",
      inputSchema: INPUTS.listPmpEvaluations,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listPmpEvaluations(input)),
  );
  server.registerTool(
    "get_pmp_evaluation",
    {
      description:
        "Read exact sector/subscriber/association snapshots, supplied interference/MCS assumptions, per-subscriber results and reconciled capacity evidence.",
      inputSchema: INPUTS.getPmpEvaluation,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getPmpEvaluation(input)),
  );
  server.registerTool(
    "evaluate_pmp_sector",
    {
      description:
        "Persist an immutable explicit-input downlink PMP run. Requires bounded sector/subscriber/association snapshots, both antenna cuts, supplied basic path loss and interference powers, sourced MCS rows and explicit airtime/overhead policy. Returns an audited write; get_pmp_evaluation reads outputs. No vendor rates, uplink, availability or regulatory approval are inferred.",
      inputSchema: INPUTS.evaluatePmpSector,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.evaluatePmpSector(input)),
  );
  server.registerTool(
    "list_rf_links",
    {
      description: "List RF links visible in scope, optionally filtered to one endpoint site.",
      inputSchema: INPUTS.listRfLinks,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listRfLinks(input)),
  );
  server.registerTool(
    "get_rf_link",
    {
      description: "Get one stored RF link by stable ID within scenario scope.",
      inputSchema: INPUTS.getRfLink,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getRfLink(input)),
  );
  server.registerTool(
    "list_rf_designs",
    {
      description:
        "List durable RF input snapshots in scenario scope, optionally filtered to one stored RF link.",
      inputSchema: INPUTS.listRfDesigns,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listRfDesigns(input)),
  );
  server.registerTool(
    "get_rf_design",
    {
      description: "Get one durable, revisioned RF design input snapshot by stable ID.",
      inputSchema: INPUTS.getRfDesign,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getRfDesign(input)),
  );
  server.registerTool(
    "list_rf_calculations",
    {
      description:
        "List durable RF calculation evidence, optionally filtered by scenario, link, design, or honest result status.",
      inputSchema: INPUTS.listRfCalculations,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listRfCalculations(input)),
  );
  server.registerTool(
    "get_rf_calculation",
    {
      description:
        "Get one durable RF calculation including model identity, exact inputs/checksum, outputs or missing-input/failure evidence, provenance, and staleness.",
      inputSchema: INPUTS.getRfCalculation,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getRfCalculation(input)),
  );
  server.registerTool(
    "analyze_terrain_package",
    {
      description:
        "Verify an Ayrical RF Studio terrain package checksum and compute curvature/Fresnel clearance from explicit frequency, antenna heights, and sampling requirements. Send the bytes once in 'content'; reuse the returned package_handle as 'package_ref' on later calls this session to avoid re-shipping megabytes. A stale handle returns not_found — re-send the bytes.",
      inputSchema: INPUTS.analyzeTerrainPackage,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: terrainOperationsAvailable },
    },
    async (input) => toolResult(await service.analyzeTerrainPackage(input)),
  );
  server.registerTool(
    "sweep_terrain_heights",
    {
      description:
        "Sweep 1..32 strictly increasing TX and RX heights (at most 1024 pairs) over a verified terrain package from acquire_terrain_profile (when datasets is enabled), CLI terrain acquire, or desktop. Send the bytes once in 'content'; reuse the returned package_handle as 'package_ref' on later calls this session to avoid re-shipping megabytes. Reports LOS/Fresnel and honest ModelNotCalculated diffraction; final designs still require LINKPlanner validation.",
      inputSchema: INPUTS.sweepTerrainHeights,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: terrainOperationsAvailable },
    },
    async (input) => toolResult(await service.sweepTerrainHeights(input)),
  );
  server.registerTool(
    "evaluate_coverage",
    {
      description:
        "Screen up to 64 candidates and 4096 subscribers (100000 pairs; full response capped at 10000) with spherical geodesy and ideal FSPL. Terrain, clutter, interference, availability, antenna heights, and vendor performance are not modeled.",
      inputSchema: INPUTS.evaluateCoverage,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.evaluateCoverage(input)),
  );
  server.registerTool(
    "calculate_stored_rf_link",
    {
      description:
        "Calculate only spherical distance and ideal FSPL from a stored RF link. Returns null budget/availability and an explicit missing-input list; it never infers terrain or reliability.",
      inputSchema: INPUTS.calculateStoredRfLink,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateStoredRfLink(input)),
  );
  server.registerTool(
    "calculate_link",
    {
      description:
        "Calculate a spherical geodesic, ideal free-space path loss, and scalar link budget between two project sites.",
      inputSchema: INPUTS.calculateLink,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateLink(input)),
  );
  server.registerTool(
    "get_itm_engine_capability",
    {
      description:
        "Report native NTIA ITM engine availability and exact model provenance for this installation.",
      inputSchema: INPUTS.getItmEngineCapability,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async () => toolResult(await service.getItmEngineCapability()),
  );
  server.registerTool(
    "calculate_itm_point_to_point",
    {
      description:
        "Run the same native NTIA ITM TLS engine as desktop and persist an audited calculation. Supply verified terrain-package JSON bytes in content and explicit camelCase parameters. Missing terrain or parameters and unavailable engines create blocked evidence. Basic transmission loss only; not availability, capacity, or regulatory approval.",
      inputSchema: INPUTS.calculateItmPointToPoint,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateItmPointToPoint(input)),
  );
  server.registerTool(
    "calculate_gaseous_attenuation",
    {
      description:
        "Calculate and durably persist an audited ITU-R P.676-13 gaseous attenuation attempt from caller-supplied atmospheric inputs. No weather values are inferred.",
      inputSchema: INPUTS.calculateGaseousAttenuation,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateGaseousAttenuation(input)),
  );
  server.registerTool(
    "calculate_rain_attenuation",
    {
      description:
        "Evaluate and durably persist an audited ITU-R P.838-3/P.530-19 rain attempt. Missing or unsupported applicability is stored as blocked evidence, never as zero loss.",
      inputSchema: INPUTS.calculateRainAttenuation,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateRainAttenuation(input)),
  );
  server.registerTool(
    "calculate_propagation_outage",
    {
      description:
        "Persist an audited single-hop P.530-19/P.841-5 propagation BER-outage chain with shallow/selective fading, rain, explicit XPD/diversity and annual conversion. Missing prerequisites block; time-range bounds remain bounds. This is not service availability.",
      inputSchema: INPUTS.calculatePropagationOutage,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculatePropagationOutage(input)),
  );
  server.registerTool(
    "calculate_multipath_outage",
    {
      description:
        "Evaluate and durably persist an audited ITU-R P.530-19 multipath attempt. Missing applicability facts are stored as blocked evidence.",
      inputSchema: INPUTS.calculateMultipathOutage,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateMultipathOutage(input)),
  );
  server.registerTool(
    "calculate_average_terrain_diffraction",
    {
      description:
        "Evaluate and durably persist an audited P.530 average-terrain diffraction attempt. Non-average or incomplete applicability is stored as blocked evidence.",
      inputSchema: INPUTS.calculateAverageTerrainDiffraction,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateAverageTerrainDiffraction(input)),
  );
  server.registerTool(
    "calculate_terrestrial_clutter",
    {
      description:
        "Evaluate and durably persist an audited P.2108 terrestrial-clutter attempt. Unsupported applicability and double counting are stored as blocked evidence.",
      inputSchema: INPUTS.calculateTerrestrialClutter,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateTerrestrialClutter(input)),
  );
  server.registerTool(
    "create_rf_design",
    {
      description:
        "Create one revision-1 durable RF input snapshot. In branch mode, scenarioId must name a non-baseline scenario created by the connection actor. Missing inputs remain explicit; the server adds audited agent provenance.",
      inputSchema: INPUTS.createRfDesign,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createRfDesign(input)),
  );
  server.registerTool(
    "update_rf_design",
    {
      description:
        "Advance an RF design revision in one audited transaction and mark prior calculated outputs stale. Non-result blocked/failed attempts remain recoverable in transaction history.",
      inputSchema: INPUTS.updateRfDesign,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateRfDesign(input)),
  );
  server.registerTool(
    "calculate_and_persist_scalar_link_budget",
    {
      description:
        "Persist a scalar link-budget invocation from caller-supplied values only. Missing required values create a blocked record; missing receiver sensitivity creates a partial result.",
      inputSchema: INPUTS.calculateAndPersistScalarLinkBudget,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateAndPersistScalarLinkBudget(input)),
  );
  server.registerTool(
    "calculate_and_persist_stored_link_fspl",
    {
      description:
        "Calculate and persist ideal FSPL from the durable design's exact distance and frequency snapshot. Missing design inputs create a blocked record; it never substitutes mutable link geometry or infers terrain or availability.",
      inputSchema: INPUTS.calculateAndPersistStoredLinkFspl,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.calculateAndPersistStoredLinkFspl(input)),
  );
  server.registerTool(
    "create_rf_link",
    {
      description:
        "Create an RF link after validating endpoint site/device/interface/equipment relationships. In branch mode, scenarioId must name a non-baseline scenario created by the connection actor.",
      inputSchema: INPUTS.createRfLink,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createRfLink(input)),
  );
  server.registerTool(
    "update_rf_link",
    {
      description: "Patch a stored RF link in one audited and reversible transaction.",
      inputSchema: INPUTS.updateRfLink,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateRfLink(input)),
  );
  server.registerTool(
    "delete_rf_link",
    {
      description: "Delete a stored RF link while retaining exact reversal data.",
      inputSchema: INPUTS.deleteRfLink,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.deleteRfLink(input)),
  );
  server.registerTool(
    "inspect_import",
    {
      description:
        "Inspect untrusted CSV, GeoJSON, KML, or base64 KMZ/LPP data, fingerprint the exact bytes, and report its detected schema and diagnostics without mutation.",
      inputSchema: INPUTS.inspectImport,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.inspectImport(input)),
  );
  server.registerTool(
    "preview_import",
    {
      description:
        "Normalize an external CSV, GeoJSON, KML, KMZ, or LPP export without mutation. KML/KMZ and LPP apply sites only; link evidence is retained for explicit RF mapping.",
      inputSchema: INPUTS.previewImport,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) =>
      toolResult(
        await service.previewImport({
          format: input.format,
          source: input.source,
          mapping: compactMapping(input.mapping),
          ...(input.scenario_ref === undefined ? {} : { scenario_ref: input.scenario_ref }),
          ...(input.application === undefined
            ? {}
            : { application: compactImportApplication(input.application) }),
        }),
      ),
  );
  server.registerTool(
    "apply_import",
    {
      description:
        'Atomically create records in an explicit scenario_ref from clean site, device, or IP exports with package-owned create-only collision rejection; scenario_ref: "baseline" is the deliberate main-edit escape hatch. Includes provenance, concurrency, idempotency, and reversal metadata.',
      inputSchema: INPUTS.applyImport,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
      availability: { readWriteAction: "import data" },
    },
    async (input) =>
      toolResult(
        await service.applyImport({
          expected_revision: input.expected_revision,
          idempotency_key: input.idempotency_key,
          reason: input.reason,
          format: input.format,
          source: input.source,
          mapping: compactMapping(input.mapping),
          ...(input.scenario_ref === undefined ? {} : { scenario_ref: input.scenario_ref }),
          ...(input.application === undefined
            ? {}
            : { application: compactImportApplication(input.application) }),
        }),
      ),
  );
  server.registerTool(
    "import_project_package",
    {
      description:
        "Apply a portable package as one audited and reversible transaction; imported engineering changes automatically stale dependent RF output. Does not read paths or URLs.",
      inputSchema: INPUTS.importProjectPackage,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async (input) => toolResult(await service.importProjectPackage(input)),
  );
}
