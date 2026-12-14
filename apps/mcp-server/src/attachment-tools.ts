import type { PlannerContractMcpServer } from "./contract-server.js";
import type { ConnectionScope } from "./policy.js";
import { toolResult } from "./server-support.js";
import type { PlannerMcpService } from "./service.js";
import { PLANNER_SERVICE_INPUT_SHAPES as INPUTS } from "./service-input-contracts.js";

export function registerAttachmentTools({
  server,
  service,
  attachmentOperationsAvailable = true,
}: {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
  scope: ConnectionScope;
  attachmentOperationsAvailable?: boolean;
}): void {
  server.registerTool(
    "add_attachment",
    {
      description:
        "Store bounded base64 attachment bytes in the local content-addressed sidecar and add audited metadata.",
      inputSchema: INPUTS.addAttachment,
      annotations: { readOnlyHint: false, idempotentHint: true },
      availability: { supportedByServer: attachmentOperationsAvailable },
    },
    async (input) => toolResult(await service.addAttachment(input)),
  );
  server.registerTool(
    "list_attachments",
    {
      description: "List attachment metadata, optionally filtered by scenario or target.",
      inputSchema: INPUTS.listAttachments,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listAttachments(input)),
  );
  server.registerTool(
    "get_attachment",
    {
      description: "Get attachment metadata and verified bytes as base64.",
      inputSchema: INPUTS.getAttachment,
      annotations: { readOnlyHint: true, idempotentHint: true },
      availability: { supportedByServer: attachmentOperationsAvailable },
    },
    async (input) => toolResult(await service.getAttachment(input)),
  );
}
