import type { PlannerContractMcpServer } from "./contract-server.js";
import { toolResult } from "./server-support.js";

/** App-owned runtime diagnostics injected into the app-free MCP contract library. */
export interface DiagnosticsToolOperations {
  getDiagnostics(): Promise<Record<string, unknown>> | Record<string, unknown>;
}

export function registerDiagnosticsTools(options: {
  server: PlannerContractMcpServer;
  operations?: DiagnosticsToolOperations;
}): void {
  const requireOperations = (): DiagnosticsToolOperations => {
    if (options.operations === undefined) {
      throw new Error("Runtime diagnostics adapter is unavailable");
    }
    return options.operations;
  };
  options.server.registerTool(
    "get_diagnostics",
    {
      title: "Get runtime and project diagnostics",
      description:
        "Return the CLI diagnostics/doctor payload for runtime, platform, native dataset helper, and configured project health.",
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: {
        supportedByServer: options.operations !== undefined,
        availableWhileProjectPending: true,
      },
    },
    async () => toolResult(await requireOperations().getDiagnostics()),
  );
}
