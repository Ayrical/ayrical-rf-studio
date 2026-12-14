import {
  BASELINE_SCENARIO_ID,
  commitTransaction,
  currentSnapshot,
  currentState,
  deviceSchema,
  HistoryConflictError,
  ipAddressSchema,
  ipPrefixSchema,
  networkInterfaceSchema,
  type ProjectCommand,
  type ProjectLedger,
  rfLinkSchema,
  siteSchema,
} from "@ayrical-rf/project-core";
import { reconcileRfRecordsForTopologyCommands } from "@ayrical-rf/rf-project";
import { scopedScenario } from "./policy.js";
import { assertScenarioWritable } from "./service-common.js";
import { McpServiceError } from "./service-errors.js";
import type { ServiceContext } from "./service-runtime.js";
import type {
  DeviceCreateInput,
  DevicePatchInput,
  InterfaceCreateInput,
  InterfacePatchInput,
  IpAddressCreateInput,
  IpAddressPatchInput,
  IpPrefixCreateInput,
  IpPrefixPatchInput,
  RfLinkCreateInput,
  RfLinkPatchInput,
  SiteCreateInput,
  SitePatchInput,
  WriteEnvelope,
  WriteResult,
} from "./service-types.js";
import {
  agentProvenance,
  applyAgentPatch,
  applySitePatch,
  assertAddressParents,
  assertAddressScope,
  assertDeviceMoveSafe,
  assertDeviceParents,
  assertDeviceUnreferenced,
  assertInterfaceMoveSafe,
  assertInterfaceUnreferenced,
  assertPrefixMoveSafe,
  assertPrefixUnreferenced,
  assertRfLinkParents,
  assertSiteUnreferenced,
  requiredAddress,
  requiredDevice,
  requiredInterface,
  requiredPrefix,
  requiredRfLink,
  requiredScenario,
  requiredSite,
} from "./topology-validation.js";

export class TopologyService {
  constructor(private readonly context: ServiceContext) {}

  private commitTopologyEntity(
    ledger: ProjectLedger,
    envelope: WriteEnvelope,
    tool: string,
    semanticInput: unknown,
    occurredAt: string,
    command: ProjectCommand,
  ): ProjectLedger {
    return commitTransaction(ledger, reconcileRfRecordsForTopologyCommands(ledger, [command]), {
      transactionId: this.context.transactionId(ledger, envelope, tool, semanticInput),
      actorId: this.context.scope.actorId,
      actorType: this.context.actorType,
      occurredAt,
      expectedRevision: envelope.expected_revision,
      reason: envelope.reason,
    });
  }

  async listSites(input: { scenario_ref?: string | undefined }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const sites = currentState(ledger).sites.filter(
      (site) => scenarioRef === undefined || site.scenarioId === scenarioRef,
    );
    return { sites, count: sites.length, revision: currentSnapshot(ledger).revision };
  }

  async getSite(input: { site_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const site = currentState(ledger).sites.find((candidate) => candidate.id === input.site_id);
    if (!site) throw new McpServiceError("not_found", `Site '${input.site_id}' was not found`);
    scopedScenario(this.context.scope, site.scenarioId);
    return { site, revision: currentSnapshot(ledger).revision };
  }

  async createSite(input: WriteEnvelope & { site: SiteCreateInput }): Promise<WriteResult> {
    const requestedScenarioRef = scopedScenario(this.context.scope, input.site.scenarioId);
    const scenarioRef = requestedScenarioRef ?? BASELINE_SCENARIO_ID;
    const semanticInput = { ...input.site, scenarioId: scenarioRef };
    return this.context.write(
      "topology",
      "create_site",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "create_site",
          semanticInput,
        );
        const state = currentState(ledger);
        assertScenarioWritable(state, scenarioRef);
        if (state.sites.some((candidate) => candidate.id === input.site.id)) {
          throw new HistoryConflictError(`Site '${input.site.id}' already exists`, "dependency");
        }
        const site = siteSchema.parse({
          ...input.site,
          scenarioId: scenarioRef,
          provenance: {
            method: this.context.provenanceMethod,
            actorId: this.context.scope.actorId,
            recordedAt: occurredAt,
          },
        });
        return commitTransaction(
          ledger,
          [{ type: "put-entity", entityType: "site", entity: site }],
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
      { scenarioWrite: { scenarioRef: requestedScenarioRef } },
    );
  }

  async updateSite(
    input: WriteEnvelope & { site_id: string; patch: SitePatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { site_id: input.site_id, patch: input.patch };
    return this.context.write(
      "topology",
      "update_site",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "update_site",
          semanticInput,
        );
        const before = state.sites.find((candidate) => candidate.id === input.site_id);
        if (!before)
          throw new McpServiceError("not_found", `Site '${input.site_id}' was not found`);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        if (input.patch.scenarioId !== undefined)
          scopedScenario(this.context.scope, input.patch.scenarioId);
        const after = siteSchema.parse(
          applySitePatch(
            before,
            input.patch,
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        );
        assertScenarioWritable(state, after.scenarioId);
        return commitTransaction(
          ledger,
          reconcileRfRecordsForTopologyCommands(ledger, [
            { type: "put-entity", entityType: "site", entity: after },
          ]),
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
  }

  async deleteSite(input: WriteEnvelope & { site_id: string }): Promise<WriteResult> {
    const semanticInput = { site_id: input.site_id };
    return this.context.write(
      "topology",
      "delete_site",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const transactionId = this.context.transactionId(
          ledger,
          input,
          "delete_site",
          semanticInput,
        );
        const before = state.sites.find((candidate) => candidate.id === input.site_id);
        if (!before)
          throw new McpServiceError("not_found", `Site '${input.site_id}' was not found`);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        assertSiteUnreferenced(state, input.site_id);
        return commitTransaction(
          ledger,
          [{ type: "delete-entity", entityType: "site", entityId: input.site_id }],
          {
            transactionId,
            actorId: this.context.scope.actorId,
            actorType: this.context.actorType,
            occurredAt,
            expectedRevision: input.expected_revision,
            reason: input.reason,
          },
        );
      },
    );
  }

  async listDevices(input: {
    scenario_ref?: string | undefined;
    site_id?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const state = currentState(ledger);
    if (input.site_id !== undefined) {
      const site = requiredSite(state, input.site_id);
      scopedScenario(this.context.scope, site.scenarioId);
      if (scenarioRef !== undefined && site.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `Site '${input.site_id}' is outside scenario '${scenarioRef}'`,
        );
    }
    const devices = state.devices.filter(
      (device) =>
        (scenarioRef === undefined || device.scenarioId === scenarioRef) &&
        (input.site_id === undefined || device.siteId === input.site_id),
    );
    return { devices, count: devices.length, revision: currentSnapshot(ledger).revision };
  }

  async getDevice(input: { device_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const device = requiredDevice(currentState(ledger), input.device_id);
    scopedScenario(this.context.scope, device.scenarioId);
    return { device, revision: currentSnapshot(ledger).revision };
  }

  async createDevice(input: WriteEnvelope & { device: DeviceCreateInput }): Promise<WriteResult> {
    const scenarioRef = scopedScenario(this.context.scope, input.device.scenarioId);
    const semanticInput = { device: input.device };
    return this.context.write(
      "topology",
      "create_device",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        if (state.devices.some(({ id }) => id === input.device.id))
          throw new HistoryConflictError(
            `Device '${input.device.id}' already exists`,
            "dependency",
          );
        assertDeviceParents(state, input.device, scenarioRef);
        assertScenarioWritable(state, input.device.scenarioId);
        const device = deviceSchema.parse({
          ...input.device,
          provenance: agentProvenance(
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        });
        return this.commitTopologyEntity(
          ledger,
          input,
          "create_device",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "device",
            entity: device,
          },
        );
      },
    );
  }

  async updateDevice(
    input: WriteEnvelope & { device_id: string; patch: DevicePatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { device_id: input.device_id, patch: input.patch };
    return this.context.write(
      "topology",
      "update_device",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredDevice(state, input.device_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        const after = deviceSchema.parse(
          applyAgentPatch(
            before,
            input.patch,
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        );
        const scenarioRef = scopedScenario(this.context.scope, after.scenarioId);
        assertDeviceParents(state, after, scenarioRef);
        assertScenarioWritable(state, after.scenarioId);
        assertDeviceMoveSafe(state, before, after);
        return this.commitTopologyEntity(
          ledger,
          input,
          "update_device",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "device",
            entity: after,
          },
        );
      },
    );
  }

  async deleteDevice(input: WriteEnvelope & { device_id: string }): Promise<WriteResult> {
    const semanticInput = { device_id: input.device_id };
    return this.context.write(
      "topology",
      "delete_device",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredDevice(state, input.device_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        assertDeviceUnreferenced(state, input.device_id);
        return this.commitTopologyEntity(
          ledger,
          input,
          "delete_device",
          semanticInput,
          occurredAt,
          {
            type: "delete-entity",
            entityType: "device",
            entityId: input.device_id,
          },
        );
      },
    );
  }

  async listInterfaces(input: {
    scenario_ref?: string | undefined;
    device_id?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const state = currentState(ledger);
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    if (input.device_id !== undefined) {
      const device = requiredDevice(state, input.device_id);
      scopedScenario(this.context.scope, device.scenarioId);
      if (scenarioRef !== undefined && device.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `Device '${input.device_id}' is outside scenario '${scenarioRef}'`,
        );
    }
    const visibleDevices = new Set(
      state.devices
        .filter((device) => scenarioRef === undefined || device.scenarioId === scenarioRef)
        .map(({ id }) => id),
    );
    const interfaces = state.interfaces.filter(
      (entry) =>
        visibleDevices.has(entry.deviceId) &&
        (input.device_id === undefined || entry.deviceId === input.device_id),
    );
    return { interfaces, count: interfaces.length, revision: currentSnapshot(ledger).revision };
  }

  async getInterface(input: { interface_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const state = currentState(ledger);
    const entry = requiredInterface(state, input.interface_id);
    scopedScenario(this.context.scope, requiredDevice(state, entry.deviceId).scenarioId);
    return { interface: entry, revision: currentSnapshot(ledger).revision };
  }

  async createInterface(
    input: WriteEnvelope & { interface: InterfaceCreateInput },
  ): Promise<WriteResult> {
    const semanticInput = { interface: input.interface };
    return this.context.write(
      "topology",
      "create_interface",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        if (state.interfaces.some(({ id }) => id === input.interface.id))
          throw new HistoryConflictError(
            `Interface '${input.interface.id}' already exists`,
            "dependency",
          );
        const device = requiredDevice(state, input.interface.deviceId);
        scopedScenario(this.context.scope, device.scenarioId);
        assertScenarioWritable(state, device.scenarioId);
        const entry = networkInterfaceSchema.parse({
          ...input.interface,
          provenance: agentProvenance(
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        });
        return this.commitTopologyEntity(
          ledger,
          input,
          "create_interface",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "interface",
            entity: entry,
          },
        );
      },
    );
  }

  async updateInterface(
    input: WriteEnvelope & { interface_id: string; patch: InterfacePatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { interface_id: input.interface_id, patch: input.patch };
    return this.context.write(
      "topology",
      "update_interface",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredInterface(state, input.interface_id);
        const beforeDevice = requiredDevice(state, before.deviceId);
        scopedScenario(this.context.scope, beforeDevice.scenarioId);
        assertScenarioWritable(state, beforeDevice.scenarioId);
        const after = networkInterfaceSchema.parse(
          applyAgentPatch(
            before,
            input.patch,
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        );
        const afterDevice = requiredDevice(state, after.deviceId);
        scopedScenario(this.context.scope, afterDevice.scenarioId);
        assertScenarioWritable(state, afterDevice.scenarioId);
        assertInterfaceMoveSafe(state, before, after);
        return this.commitTopologyEntity(
          ledger,
          input,
          "update_interface",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "interface",
            entity: after,
          },
        );
      },
    );
  }

  async deleteInterface(input: WriteEnvelope & { interface_id: string }): Promise<WriteResult> {
    const semanticInput = { interface_id: input.interface_id };
    return this.context.write(
      "topology",
      "delete_interface",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredInterface(state, input.interface_id);
        const device = requiredDevice(state, before.deviceId);
        scopedScenario(this.context.scope, device.scenarioId);
        assertScenarioWritable(state, device.scenarioId);
        assertInterfaceUnreferenced(state, input.interface_id);
        return this.commitTopologyEntity(
          ledger,
          input,
          "delete_interface",
          semanticInput,
          occurredAt,
          {
            type: "delete-entity",
            entityType: "interface",
            entityId: input.interface_id,
          },
        );
      },
    );
  }

  async listIpPrefixes(input: {
    scenario_ref?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    const ipPrefixes = currentState(ledger).ipPrefixes.filter(
      (prefix) => scenarioRef === undefined || prefix.scenarioId === scenarioRef,
    );
    return {
      ip_prefixes: ipPrefixes,
      count: ipPrefixes.length,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async getIpPrefix(input: { prefix_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const prefix = requiredPrefix(currentState(ledger), input.prefix_id);
    scopedScenario(this.context.scope, prefix.scenarioId);
    return { ip_prefix: prefix, revision: currentSnapshot(ledger).revision };
  }

  async createIpPrefix(
    input: WriteEnvelope & { ip_prefix: IpPrefixCreateInput },
  ): Promise<WriteResult> {
    const semanticInput = { ip_prefix: input.ip_prefix };
    return this.context.write(
      "topology",
      "create_ip_prefix",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        if (state.ipPrefixes.some(({ id }) => id === input.ip_prefix.id))
          throw new HistoryConflictError(
            `IP prefix '${input.ip_prefix.id}' already exists`,
            "dependency",
          );
        const scenarioRef = scopedScenario(this.context.scope, input.ip_prefix.scenarioId);
        requiredScenario(state, scenarioRef);
        assertScenarioWritable(state, input.ip_prefix.scenarioId);
        const prefix = ipPrefixSchema.parse({
          ...input.ip_prefix,
          provenance: agentProvenance(
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        });
        return this.commitTopologyEntity(
          ledger,
          input,
          "create_ip_prefix",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "ipPrefix",
            entity: prefix,
          },
        );
      },
    );
  }

  async updateIpPrefix(
    input: WriteEnvelope & { prefix_id: string; patch: IpPrefixPatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { prefix_id: input.prefix_id, patch: input.patch };
    return this.context.write(
      "topology",
      "update_ip_prefix",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredPrefix(state, input.prefix_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        const after = ipPrefixSchema.parse(
          applyAgentPatch(
            before,
            input.patch,
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        );
        const scenarioRef = scopedScenario(this.context.scope, after.scenarioId);
        requiredScenario(state, scenarioRef);
        assertScenarioWritable(state, after.scenarioId);
        assertPrefixMoveSafe(state, before, after);
        return this.commitTopologyEntity(
          ledger,
          input,
          "update_ip_prefix",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "ipPrefix",
            entity: after,
          },
        );
      },
    );
  }

  async deleteIpPrefix(input: WriteEnvelope & { prefix_id: string }): Promise<WriteResult> {
    const semanticInput = { prefix_id: input.prefix_id };
    return this.context.write(
      "topology",
      "delete_ip_prefix",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredPrefix(state, input.prefix_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        assertPrefixUnreferenced(state, input.prefix_id);
        return this.commitTopologyEntity(
          ledger,
          input,
          "delete_ip_prefix",
          semanticInput,
          occurredAt,
          {
            type: "delete-entity",
            entityType: "ipPrefix",
            entityId: input.prefix_id,
          },
        );
      },
    );
  }

  async listIpAddresses(input: {
    scenario_ref?: string | undefined;
    interface_id?: string | undefined;
    prefix_id?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const state = currentState(ledger);
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    if (input.interface_id !== undefined) {
      const entry = requiredInterface(state, input.interface_id);
      const device = requiredDevice(state, entry.deviceId);
      scopedScenario(this.context.scope, device.scenarioId);
      if (scenarioRef !== undefined && device.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `Interface '${input.interface_id}' is outside scenario '${scenarioRef}'`,
        );
    }
    if (input.prefix_id !== undefined) {
      const prefix = requiredPrefix(state, input.prefix_id);
      scopedScenario(this.context.scope, prefix.scenarioId);
      if (scenarioRef !== undefined && prefix.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `IP prefix '${input.prefix_id}' is outside scenario '${scenarioRef}'`,
        );
    }
    const visibleInterfaces = new Set(
      state.interfaces
        .filter((entry) => {
          const device = state.devices.find(({ id }) => id === entry.deviceId);
          return (
            device !== undefined && (scenarioRef === undefined || device.scenarioId === scenarioRef)
          );
        })
        .map(({ id }) => id),
    );
    const ipAddresses = state.ipAddresses.filter(
      (address) =>
        visibleInterfaces.has(address.interfaceId) &&
        (input.interface_id === undefined || address.interfaceId === input.interface_id) &&
        (input.prefix_id === undefined || address.prefixId === input.prefix_id),
    );
    return {
      ip_addresses: ipAddresses,
      count: ipAddresses.length,
      revision: currentSnapshot(ledger).revision,
    };
  }

  async getIpAddress(input: { address_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("topology");
    const state = currentState(ledger);
    const address = requiredAddress(state, input.address_id);
    assertAddressScope(this.context.scope, state, address);
    return { ip_address: address, revision: currentSnapshot(ledger).revision };
  }

  async createIpAddress(
    input: WriteEnvelope & { ip_address: IpAddressCreateInput },
  ): Promise<WriteResult> {
    const semanticInput = { ip_address: input.ip_address };
    return this.context.write(
      "topology",
      "create_ip_address",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        if (state.ipAddresses.some(({ id }) => id === input.ip_address.id))
          throw new HistoryConflictError(
            `IP address '${input.ip_address.id}' already exists`,
            "dependency",
          );
        assertAddressParents(this.context.scope, state, input.ip_address);
        const device = requiredDevice(
          state,
          requiredInterface(state, input.ip_address.interfaceId).deviceId,
        );
        assertScenarioWritable(state, device.scenarioId);
        const address = ipAddressSchema.parse({
          ...input.ip_address,
          provenance: agentProvenance(
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        });
        return this.commitTopologyEntity(
          ledger,
          input,
          "create_ip_address",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "ipAddress",
            entity: address,
          },
        );
      },
    );
  }

  async updateIpAddress(
    input: WriteEnvelope & { address_id: string; patch: IpAddressPatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { address_id: input.address_id, patch: input.patch };
    return this.context.write(
      "topology",
      "update_ip_address",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredAddress(state, input.address_id);
        assertAddressScope(this.context.scope, state, before);
        const beforeDevice = requiredDevice(
          state,
          requiredInterface(state, before.interfaceId).deviceId,
        );
        assertScenarioWritable(state, beforeDevice.scenarioId);
        const after = ipAddressSchema.parse(
          applyAgentPatch(
            before,
            input.patch,
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        );
        assertAddressParents(this.context.scope, state, after);
        const afterDevice = requiredDevice(
          state,
          requiredInterface(state, after.interfaceId).deviceId,
        );
        assertScenarioWritable(state, afterDevice.scenarioId);
        return this.commitTopologyEntity(
          ledger,
          input,
          "update_ip_address",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "ipAddress",
            entity: after,
          },
        );
      },
    );
  }

  async deleteIpAddress(input: WriteEnvelope & { address_id: string }): Promise<WriteResult> {
    const semanticInput = { address_id: input.address_id };
    return this.context.write(
      "topology",
      "delete_ip_address",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredAddress(state, input.address_id);
        assertAddressScope(this.context.scope, state, before);
        const device = requiredDevice(state, requiredInterface(state, before.interfaceId).deviceId);
        assertScenarioWritable(state, device.scenarioId);
        return this.commitTopologyEntity(
          ledger,
          input,
          "delete_ip_address",
          semanticInput,
          occurredAt,
          {
            type: "delete-entity",
            entityType: "ipAddress",
            entityId: input.address_id,
          },
        );
      },
    );
  }

  async listRfLinks(input: {
    scenario_ref?: string | undefined;
    site_id?: string | undefined;
  }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const state = currentState(ledger);
    const scenarioRef = scopedScenario(this.context.scope, input.scenario_ref);
    if (input.site_id !== undefined) {
      const site = requiredSite(state, input.site_id);
      scopedScenario(this.context.scope, site.scenarioId);
      if (scenarioRef !== undefined && site.scenarioId !== scenarioRef)
        throw new McpServiceError(
          "dependency_conflict",
          `Site '${input.site_id}' is outside scenario '${scenarioRef}'`,
        );
    }
    const rfLinks = state.rfLinks.filter(
      (link) =>
        (scenarioRef === undefined || link.scenarioId === scenarioRef) &&
        (input.site_id === undefined ||
          link.endpointA.siteId === input.site_id ||
          link.endpointB.siteId === input.site_id),
    );
    return { rf_links: rfLinks, count: rfLinks.length, revision: currentSnapshot(ledger).revision };
  }

  async getRfLink(input: { rf_link_id: string }): Promise<Record<string, unknown>> {
    const ledger = await this.context.load("rf");
    const link = requiredRfLink(currentState(ledger), input.rf_link_id);
    scopedScenario(this.context.scope, link.scenarioId);
    return { rf_link: link, revision: currentSnapshot(ledger).revision };
  }

  async createRfLink(input: WriteEnvelope & { rf_link: RfLinkCreateInput }): Promise<WriteResult> {
    const semanticInput = { rf_link: input.rf_link };
    return this.context.write(
      "rf",
      "create_rf_link",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        if (state.rfLinks.some(({ id }) => id === input.rf_link.id))
          throw new HistoryConflictError(
            `RF link '${input.rf_link.id}' already exists`,
            "dependency",
          );
        const scenarioRef = scopedScenario(this.context.scope, input.rf_link.scenarioId);
        requiredScenario(state, scenarioRef);
        assertScenarioWritable(state, input.rf_link.scenarioId);
        assertRfLinkParents(state, input.rf_link);
        const link = rfLinkSchema.parse({
          ...input.rf_link,
          provenance: agentProvenance(
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        });
        return this.commitTopologyEntity(
          ledger,
          input,
          "create_rf_link",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "rfLink",
            entity: link,
          },
        );
      },
    );
  }

  async updateRfLink(
    input: WriteEnvelope & { rf_link_id: string; patch: RfLinkPatchInput },
  ): Promise<WriteResult> {
    const semanticInput = { rf_link_id: input.rf_link_id, patch: input.patch };
    return this.context.write(
      "rf",
      "update_rf_link",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredRfLink(state, input.rf_link_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        const after = rfLinkSchema.parse(
          applyAgentPatch(
            before,
            input.patch,
            this.context.scope.actorId,
            occurredAt,
            this.context.provenanceMethod,
          ),
        );
        const scenarioRef = scopedScenario(this.context.scope, after.scenarioId);
        requiredScenario(state, scenarioRef);
        assertScenarioWritable(state, after.scenarioId);
        assertRfLinkParents(state, after);
        return this.commitTopologyEntity(
          ledger,
          input,
          "update_rf_link",
          semanticInput,
          occurredAt,
          {
            type: "put-entity",
            entityType: "rfLink",
            entity: after,
          },
        );
      },
    );
  }

  async deleteRfLink(input: WriteEnvelope & { rf_link_id: string }): Promise<WriteResult> {
    const semanticInput = { rf_link_id: input.rf_link_id };
    return this.context.write(
      "rf",
      "delete_rf_link",
      input,
      semanticInput,
      (ledger, occurredAt) => {
        const state = currentState(ledger);
        const before = requiredRfLink(state, input.rf_link_id);
        scopedScenario(this.context.scope, before.scenarioId);
        assertScenarioWritable(state, before.scenarioId);
        return this.commitTopologyEntity(
          ledger,
          input,
          "delete_rf_link",
          semanticInput,
          occurredAt,
          {
            type: "delete-entity",
            entityType: "rfLink",
            entityId: input.rf_link_id,
          },
        );
      },
    );
  }
}
