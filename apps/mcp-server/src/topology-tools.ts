import type { PlannerContractMcpServer } from "./contract-server.js";
import type { PlannerMcpService } from "./service.js";
import { PLANNER_SERVICE_INPUT_SHAPES as INPUTS } from "./service-input-contracts.js";

interface RegistrationContext {
  server: PlannerContractMcpServer;
  service: PlannerMcpService;
}

import { toolResult } from "./server-support.js";
export function registerTopologyTools({ server, service }: RegistrationContext): void {
  server.registerTool(
    "list_sites",
    {
      description: "List sites visible within the connection's optional scenario scope.",
      inputSchema: INPUTS.listSites,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listSites(input)),
  );
  server.registerTool(
    "get_site",
    {
      description: "Get one site by stable ID within the connection scope.",
      inputSchema: INPUTS.getSite,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getSite(input)),
  );
  server.registerTool(
    "list_devices",
    {
      description: "List scenario-scoped devices, optionally filtered to one site.",
      inputSchema: INPUTS.listDevices,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listDevices(input)),
  );
  server.registerTool(
    "get_device",
    {
      description: "Get one device after deriving and enforcing its scenario scope.",
      inputSchema: INPUTS.getDevice,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getDevice(input)),
  );
  server.registerTool(
    "list_interfaces",
    {
      description: "List network interfaces whose parent devices are visible in scope.",
      inputSchema: INPUTS.listInterfaces,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listInterfaces(input)),
  );
  server.registerTool(
    "get_interface",
    {
      description: "Get one interface after deriving scope through its parent device.",
      inputSchema: INPUTS.getInterface,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getInterface(input)),
  );
  server.registerTool(
    "list_ip_prefixes",
    {
      description: "List IP prefixes visible in the requested or connection scenario.",
      inputSchema: INPUTS.listIpPrefixes,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listIpPrefixes(input)),
  );
  server.registerTool(
    "get_ip_prefix",
    {
      description: "Get one scenario-scoped IP prefix.",
      inputSchema: INPUTS.getIpPrefix,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getIpPrefix(input)),
  );
  server.registerTool(
    "list_ip_addresses",
    {
      description:
        "List IP addresses visible through their parent interfaces, optionally filtered by interface or prefix.",
      inputSchema: INPUTS.listIpAddresses,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.listIpAddresses(input)),
  );
  server.registerTool(
    "get_ip_address",
    {
      description: "Get one IP address after deriving scope through its interface and device.",
      inputSchema: INPUTS.getIpAddress,
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.getIpAddress(input)),
  );

  server.registerTool(
    "create_site",
    {
      description:
        'Create a site in one audited transaction. Name its scenario explicitly; scenarioId: "baseline" is the deliberate main-edit escape hatch. Provenance and actor identity come from the connection.',
      inputSchema: INPUTS.createSite,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createSite(input)),
  );
  server.registerTool(
    "update_site",
    {
      description:
        "Patch a site in one audited transaction with optimistic concurrency and idempotency.",
      inputSchema: INPUTS.updateSite,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateSite(input)),
  );
  server.registerTool(
    "delete_site",
    {
      description:
        "Delete a site while retaining its prior value in reversible transaction history.",
      inputSchema: INPUTS.deleteSite,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      },
    },
    async (input) => toolResult(await service.deleteSite(input)),
  );
  server.registerTool(
    "create_device",
    {
      description:
        "Create a device with validated site, scenario, and equipment references. In branch mode, scenarioId must name a non-baseline scenario created by the connection actor.",
      inputSchema: INPUTS.createDevice,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createDevice(input)),
  );
  server.registerTool(
    "update_device",
    {
      description: "Patch a device in one audited, reversible transaction.",
      inputSchema: INPUTS.updateDevice,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateDevice(input)),
  );
  server.registerTool(
    "delete_device",
    {
      description: "Delete an unreferenced device while preserving exact reversal data.",
      inputSchema: INPUTS.deleteDevice,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.deleteDevice(input)),
  );
  server.registerTool(
    "create_interface",
    {
      description: "Create a network interface on an in-scope device.",
      inputSchema: INPUTS.createInterface,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createInterface(input)),
  );
  server.registerTool(
    "update_interface",
    {
      description: "Patch a network interface with parent and dependency validation.",
      inputSchema: INPUTS.updateInterface,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateInterface(input)),
  );
  server.registerTool(
    "delete_interface",
    {
      description: "Delete an interface only when no IP address or RF link references it.",
      inputSchema: INPUTS.deleteInterface,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.deleteInterface(input)),
  );
  server.registerTool(
    "create_ip_prefix",
    {
      description:
        "Create a validated IPv4 or IPv6 prefix in one scenario. In branch mode, scenarioId must name a non-baseline scenario created by the connection actor.",
      inputSchema: INPUTS.createIpPrefix,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createIpPrefix(input)),
  );
  server.registerTool(
    "update_ip_prefix",
    {
      description: "Patch an IP prefix without creating cross-scenario address references.",
      inputSchema: INPUTS.updateIpPrefix,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateIpPrefix(input)),
  );
  server.registerTool(
    "delete_ip_prefix",
    {
      description: "Delete an IP prefix only when no IP address references it.",
      inputSchema: INPUTS.deleteIpPrefix,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.deleteIpPrefix(input)),
  );
  server.registerTool(
    "create_ip_address",
    {
      description: "Create a validated IP address on an in-scope interface and prefix.",
      inputSchema: INPUTS.createIpAddress,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.createIpAddress(input)),
  );
  server.registerTool(
    "update_ip_address",
    {
      description: "Patch an IP address while enforcing interface/prefix scenario parity.",
      inputSchema: INPUTS.updateIpAddress,
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    async (input) => toolResult(await service.updateIpAddress(input)),
  );
  server.registerTool(
    "delete_ip_address",
    {
      description: "Delete an IP address in one reversible transaction.",
      inputSchema: INPUTS.deleteIpAddress,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async (input) => toolResult(await service.deleteIpAddress(input)),
  );
}
