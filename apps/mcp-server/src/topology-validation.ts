import type {
  Device,
  IpAddress,
  IpPrefix,
  NetworkInterface,
  ProjectState,
  RfLink,
  Site,
} from "@ayrical-rf/project-core";
import { type ConnectionScope, scopedScenario } from "./policy.js";
import { McpServiceError } from "./service-errors.js";
import type { RfEndpointInput, SitePatchInput } from "./service-types.js";

export function applySitePatch(
  before: Site,
  patch: SitePatchInput,
  actorId: string,
  occurredAt: string,
  provenanceMethod: "manual" | "agent" = "agent",
): Record<string, unknown> {
  const after: Record<string, unknown> = { ...before };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete after[key];
    else if (value !== undefined) after[key] = value;
  }
  after.id = before.id;
  // Import lineage describes where the site came from and survives later site edits.
  const { source, sourceRevision, confidence, notes } = before.provenance;
  after.provenance = {
    ...agentProvenance(actorId, occurredAt, provenanceMethod),
    ...(source === undefined ? {} : { source }),
    ...(sourceRevision === undefined ? {} : { sourceRevision }),
    ...(confidence === undefined ? {} : { confidence }),
    ...(notes === undefined ? {} : { notes }),
  };
  return after;
}

export function agentProvenance(
  actorId: string,
  recordedAt: string,
  method: "manual" | "agent" = "agent",
) {
  return { method, actorId, recordedAt };
}

export function applyAgentPatch<T extends { id: string }>(
  before: T,
  patch: object,
  actorId: string,
  occurredAt: string,
  provenanceMethod: "manual" | "agent" = "agent",
): Record<string, unknown> {
  const after: Record<string, unknown> = { ...before };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete after[key];
    else if (value !== undefined) after[key] = value;
  }
  after.id = before.id;
  after.provenance = agentProvenance(actorId, occurredAt, provenanceMethod);
  return after;
}

export function requiredScenario(state: ProjectState, scenarioId: string | undefined): void {
  if (scenarioId === undefined || !state.scenarios.some(({ id }) => id === scenarioId))
    throw new McpServiceError("not_found", `Scenario '${scenarioId ?? "undefined"}' was not found`);
}

export function requiredSite(state: ProjectState, siteId: string): Site {
  const site = state.sites.find(({ id }) => id === siteId);
  if (!site) throw new McpServiceError("not_found", `Site '${siteId}' was not found`);
  return site;
}

export function requiredDevice(state: ProjectState, deviceId: string): Device {
  const device = state.devices.find(({ id }) => id === deviceId);
  if (!device) throw new McpServiceError("not_found", `Device '${deviceId}' was not found`);
  return device;
}

export function requiredInterface(state: ProjectState, interfaceId: string): NetworkInterface {
  const entry = state.interfaces.find(({ id }) => id === interfaceId);
  if (!entry) throw new McpServiceError("not_found", `Interface '${interfaceId}' was not found`);
  return entry;
}

export function requiredPrefix(state: ProjectState, prefixId: string): IpPrefix {
  const prefix = state.ipPrefixes.find(({ id }) => id === prefixId);
  if (!prefix) throw new McpServiceError("not_found", `IP prefix '${prefixId}' was not found`);
  return prefix;
}

export function requiredAddress(state: ProjectState, addressId: string): IpAddress {
  const address = state.ipAddresses.find(({ id }) => id === addressId);
  if (!address) throw new McpServiceError("not_found", `IP address '${addressId}' was not found`);
  return address;
}

export function requiredRfLink(state: ProjectState, rfLinkId: string): RfLink {
  const link = state.rfLinks.find(({ id }) => id === rfLinkId);
  if (!link) throw new McpServiceError("not_found", `RF link '${rfLinkId}' was not found`);
  return link;
}

export function assertDeviceParents(
  state: ProjectState,
  device: { scenarioId: string; siteId: string; equipmentId?: string | undefined },
  scenarioRef: string | undefined,
): void {
  requiredScenario(state, scenarioRef);
  const site = requiredSite(state, device.siteId);
  if (site.scenarioId !== device.scenarioId)
    throw new McpServiceError(
      "dependency_conflict",
      `Site '${site.id}' belongs to another scenario`,
    );
  if (device.equipmentId && !state.equipment.some(({ id }) => id === device.equipmentId))
    throw new McpServiceError("not_found", `Equipment '${device.equipmentId}' was not found`);
}

export function assertDeviceMoveSafe(state: ProjectState, before: Device, after: Device): void {
  if (before.siteId === after.siteId && before.scenarioId === after.scenarioId) return;
  const link = state.rfLinks.find(
    ({ endpointA, endpointB }) =>
      endpointA.deviceId === before.id || endpointB.deviceId === before.id,
  );
  if (link)
    throw new McpServiceError(
      "dependency_conflict",
      `Device '${before.id}' cannot move while RF link '${link.id}' references it`,
    );
  const interfaceIds = new Set(
    state.interfaces.filter(({ deviceId }) => deviceId === before.id).map(({ id }) => id),
  );
  const address = state.ipAddresses.find(
    (candidate) =>
      interfaceIds.has(candidate.interfaceId) &&
      candidate.prefixId !== undefined &&
      requiredPrefix(state, candidate.prefixId).scenarioId !== after.scenarioId,
  );
  if (address)
    throw new McpServiceError(
      "dependency_conflict",
      `Device '${before.id}' cannot move because IP address '${address.id}' uses a prefix in another scenario`,
    );
}

export function assertInterfaceMoveSafe(
  state: ProjectState,
  before: NetworkInterface,
  after: NetworkInterface,
): void {
  if (before.deviceId === after.deviceId) return;
  const link = state.rfLinks.find(
    ({ endpointA, endpointB }) =>
      endpointA.interfaceId === before.id || endpointB.interfaceId === before.id,
  );
  if (link)
    throw new McpServiceError(
      "dependency_conflict",
      `Interface '${before.id}' cannot move while RF link '${link.id}' references it`,
    );
  const targetScenario = requiredDevice(state, after.deviceId).scenarioId;
  const address = state.ipAddresses.find(
    (candidate) =>
      candidate.interfaceId === before.id &&
      candidate.prefixId !== undefined &&
      requiredPrefix(state, candidate.prefixId).scenarioId !== targetScenario,
  );
  if (address)
    throw new McpServiceError(
      "dependency_conflict",
      `Interface '${before.id}' cannot move because IP address '${address.id}' uses a prefix in another scenario`,
    );
}

export function assertPrefixMoveSafe(state: ProjectState, before: IpPrefix, after: IpPrefix): void {
  if (before.scenarioId === after.scenarioId) return;
  const address = state.ipAddresses.find(({ prefixId }) => prefixId === before.id);
  if (!address) return;
  const entry = requiredInterface(state, address.interfaceId);
  const device = requiredDevice(state, entry.deviceId);
  if (device.scenarioId !== after.scenarioId)
    throw new McpServiceError(
      "dependency_conflict",
      `IP prefix '${before.id}' cannot move because address '${address.id}' belongs to another scenario`,
    );
}

export function assertAddressScope(
  scope: ConnectionScope,
  state: ProjectState,
  address: IpAddress,
): void {
  const entry = requiredInterface(state, address.interfaceId);
  const device = requiredDevice(state, entry.deviceId);
  scopedScenario(scope, device.scenarioId);
  if (address.prefixId !== undefined) {
    const prefix = requiredPrefix(state, address.prefixId);
    if (prefix.scenarioId !== device.scenarioId)
      throw new McpServiceError(
        "dependency_conflict",
        `IP address '${address.id}' has cross-scenario parent references`,
      );
  }
}

export function assertAddressParents(
  scope: ConnectionScope,
  state: ProjectState,
  address: { id: string; interfaceId: string; prefixId?: string | undefined },
): void {
  const entry = requiredInterface(state, address.interfaceId);
  const device = requiredDevice(state, entry.deviceId);
  scopedScenario(scope, device.scenarioId);
  if (address.prefixId !== undefined) {
    const prefix = requiredPrefix(state, address.prefixId);
    scopedScenario(scope, prefix.scenarioId);
    if (prefix.scenarioId !== device.scenarioId)
      throw new McpServiceError(
        "dependency_conflict",
        `IP address '${address.id}' interface and prefix must belong to one scenario`,
      );
  }
}

/** The parent references an RF endpoint may carry, independent of its engineering values. */
type RfEndpointParents = Pick<
  RfEndpointInput,
  "siteId" | "deviceId" | "interfaceId" | "antennaEquipmentId"
>;

export function assertRfEndpoint(
  state: ProjectState,
  scenarioId: string,
  endpoint: RfEndpointParents,
): void {
  const site = requiredSite(state, endpoint.siteId);
  if (site.scenarioId !== scenarioId)
    throw new McpServiceError(
      "dependency_conflict",
      `RF endpoint site '${site.id}' belongs to another scenario`,
    );
  if (endpoint.deviceId !== undefined) {
    const device = requiredDevice(state, endpoint.deviceId);
    if (device.siteId !== endpoint.siteId)
      throw new McpServiceError(
        "dependency_conflict",
        `RF endpoint device '${device.id}' belongs to another site`,
      );
  }
  if (endpoint.interfaceId !== undefined) {
    if (endpoint.deviceId === undefined)
      throw new McpServiceError(
        "validation_failed",
        "RF endpoint interface requires an endpoint device",
      );
    const entry = requiredInterface(state, endpoint.interfaceId);
    if (entry.deviceId !== endpoint.deviceId)
      throw new McpServiceError(
        "dependency_conflict",
        `RF endpoint interface '${entry.id}' belongs to another device`,
      );
  }
  if (
    endpoint.antennaEquipmentId !== undefined &&
    !state.equipment.some(({ id }) => id === endpoint.antennaEquipmentId)
  )
    throw new McpServiceError(
      "not_found",
      `Equipment '${endpoint.antennaEquipmentId}' was not found`,
    );
}

/** Only the parent references are checked here, so links with unresolved RF values are accepted. */
export function assertRfLinkParents(
  state: ProjectState,
  link: { scenarioId: string; endpointA: RfEndpointParents; endpointB: RfEndpointParents },
): void {
  assertRfEndpoint(state, link.scenarioId, link.endpointA);
  assertRfEndpoint(state, link.scenarioId, link.endpointB);
  if (link.endpointA.siteId === link.endpointB.siteId)
    throw new McpServiceError("validation_failed", "RF link endpoints must be at different sites");
}

export function assertSiteUnreferenced(state: ProjectState, siteId: string): void {
  const device = state.devices.find(({ siteId: parentId }) => parentId === siteId);
  if (device)
    throw new McpServiceError(
      "dependency_conflict",
      `Site '${siteId}' is still referenced by device '${device.id}'`,
    );
  const link = state.rfLinks.find(
    ({ endpointA, endpointB }) => endpointA.siteId === siteId || endpointB.siteId === siteId,
  );
  if (link)
    throw new McpServiceError(
      "dependency_conflict",
      `Site '${siteId}' is still referenced by RF link '${link.id}'`,
    );
}

export function assertDeviceUnreferenced(state: ProjectState, deviceId: string): void {
  const entry = state.interfaces.find(({ deviceId: parentId }) => parentId === deviceId);
  if (entry)
    throw new McpServiceError(
      "dependency_conflict",
      `Device '${deviceId}' is still referenced by interface '${entry.id}'`,
    );
  const link = state.rfLinks.find(
    ({ endpointA, endpointB }) =>
      endpointA.deviceId === deviceId || endpointB.deviceId === deviceId,
  );
  if (link)
    throw new McpServiceError(
      "dependency_conflict",
      `Device '${deviceId}' is still referenced by RF link '${link.id}'`,
    );
}

export function assertInterfaceUnreferenced(state: ProjectState, interfaceId: string): void {
  const address = state.ipAddresses.find(({ interfaceId: parentId }) => parentId === interfaceId);
  if (address)
    throw new McpServiceError(
      "dependency_conflict",
      `Interface '${interfaceId}' is still referenced by IP address '${address.id}'`,
    );
  const link = state.rfLinks.find(
    ({ endpointA, endpointB }) =>
      endpointA.interfaceId === interfaceId || endpointB.interfaceId === interfaceId,
  );
  if (link)
    throw new McpServiceError(
      "dependency_conflict",
      `Interface '${interfaceId}' is still referenced by RF link '${link.id}'`,
    );
}

export function assertPrefixUnreferenced(state: ProjectState, prefixId: string): void {
  const address = state.ipAddresses.find(({ prefixId: parentId }) => parentId === prefixId);
  if (address)
    throw new McpServiceError(
      "dependency_conflict",
      `IP prefix '${prefixId}' is still referenced by IP address '${address.id}'`,
    );
}
