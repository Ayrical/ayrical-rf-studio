import type { PlannerContractMcpServer } from "./contract-server.js";
import { toolResult } from "./server-support.js";
import type { PlannerMcpService } from "./service.js";
import { PLANNER_SERVICE_INPUT_SHAPES as INPUTS } from "./service-input-contracts.js";

export function registerClimateTools({
  server,
  service,
}: {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
}) {
  server.registerTool(
    "lookup_climate_grid",
    {
      description:
        "Interpolate an explicitly supplied original ITU climate grid. Supports P.837-8 R001.TXT, P.530-19 LogK.csv/dN75.csv and P.453-14 annual DN_50d00_v1.txt. Returns corner/weight/source provenance and compatible model input fields. No network access or project mutation. Use path-centre coordinates for P.530; gradient maps are not ITM surface refractivity. Preserve input_provenance when calculating.",
      inputSchema: INPUTS.lookupClimateGrid,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.lookupClimateGrid(input)),
  );
}
