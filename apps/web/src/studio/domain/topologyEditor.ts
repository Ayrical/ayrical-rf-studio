import {
  commitTransaction,
  currentSnapshot,
  type EntityTypeMap,
  type ProjectCommand,
  type ProjectLedger,
  type ProjectState,
  type Provenance,
} from "@ayrical-rf/project-core";
import { reconcileRfRecordsForTopologyCommands } from "@ayrical-rf/rf-project";

export type EditableEntityType =
  | "equipment"
  | "site"
  | "device"
  | "interface"
  | "ipPrefix"
  | "ipAddress"
  | "rfLink";

export interface EditorIntent {
  mode: "create" | "edit";
  entityType: EditableEntityType;
  entityId?: string;
  parentId?: string;
  /** Prefill for a site created by clicking the map (placement / "Add site here"). */
  initialCoordinates?: { latitude: number; longitude: number };
}

export interface TopologyApplyResponse {
  ok: boolean;
  message: string;
  transactionId?: string;
}

export interface DeleteImpact {
  commands: ProjectCommand[];
  labels: string[];
}

export function createEntityId(entityType: EditableEntityType): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  const prefix =
    entityType === "ipPrefix" ? "prefix" : entityType === "ipAddress" ? "ip" : entityType;
  return `${prefix}:local:${random}`;
}

export function manualProvenance(occurredAt: string): Provenance {
  return {
    method: "manual",
    actorId: "user:local",
    recordedAt: occurredAt,
    source: "Ayrical RF Studio desktop editor",
  };
}

function transactionId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return `transaction:${prefix}:${random}`;
}

export function commitTopologyCommands(
  ledger: ProjectLedger,
  commands: readonly ProjectCommand[],
  expectedRevision: number,
  reason: string,
  occurredAt: string,
): { ledger: ProjectLedger; transactionId: string } {
  const id = transactionId("desktop-edit");
  const next = commitTransaction(ledger, reconcileRfRecordsForTopologyCommands(ledger, commands), {
    transactionId: id,
    actorId: "user:local",
    actorType: "human",
    occurredAt,
    expectedRevision,
    reason: reason.trim(),
  });
  return { ledger: next, transactionId: id };
}

export function entityForType<K extends EditableEntityType>(
  state: ProjectState,
  entityType: K,
  entityId: string,
): EntityTypeMap[K] | undefined {
  const collections: { [T in EditableEntityType]: EntityTypeMap[T][] } = {
    equipment: state.equipment,
    site: state.sites,
    device: state.devices,
    interface: state.interfaces,
    ipPrefix: state.ipPrefixes,
    ipAddress: state.ipAddresses,
    rfLink: state.rfLinks,
  };
  return collections[entityType].find((entity) => entity.id === entityId) as
    | EntityTypeMap[K]
    | undefined;
}

function addDelete(
  commands: ProjectCommand[],
  labels: string[],
  seen: Set<string>,
  entityType: EditableEntityType,
  entityId: string,
  label: string,
): void {
  const key = `${entityType}:${entityId}`;
  if (seen.has(key)) return;
  seen.add(key);
  commands.push({ type: "delete-entity", entityType, entityId });
  labels.push(label);
}

export function deletionImpact(
  state: ProjectState,
  entityType: EditableEntityType,
  entityId: string,
): DeleteImpact {
  const commands: ProjectCommand[] = [];
  const labels: string[] = [];
  const seen = new Set<string>();
  const interfacesForDevices = (deviceIds: Set<string>) =>
    state.interfaces.filter((entry) => deviceIds.has(entry.deviceId));
  const linkedTo = (siteIds: Set<string>, deviceIds: Set<string>, interfaceIds: Set<string>) =>
    state.rfLinks.filter((link) =>
      [link.endpointA, link.endpointB].some(
        (endpoint) =>
          siteIds.has(endpoint.siteId) ||
          (endpoint.deviceId ? deviceIds.has(endpoint.deviceId) : false) ||
          (endpoint.interfaceId ? interfaceIds.has(endpoint.interfaceId) : false),
      ),
    );

  if (entityType === "equipment") {
    for (const device of state.devices.filter((entry) => entry.equipmentId === entityId)) {
      const { equipmentId: _removed, ...unassigned } = device;
      commands.push({ type: "put-entity", entityType: "device", entity: unassigned });
      labels.push(`Clear equipment assignment: ${device.name}`);
    }
    for (const link of state.rfLinks) {
      const endpointA =
        link.endpointA.antennaEquipmentId === entityId
          ? (({ antennaEquipmentId: _removed, ...endpoint }) => endpoint)(link.endpointA)
          : link.endpointA;
      const endpointB =
        link.endpointB.antennaEquipmentId === entityId
          ? (({ antennaEquipmentId: _removed, ...endpoint }) => endpoint)(link.endpointB)
          : link.endpointB;
      if (endpointA !== link.endpointA || endpointB !== link.endpointB) {
        commands.push({
          type: "put-entity",
          entityType: "rfLink",
          entity: { ...link, endpointA, endpointB },
        });
        labels.push(`Clear antenna assignment: ${link.name}`);
      }
    }
  }

  if (entityType === "site" || entityType === "device" || entityType === "interface") {
    const siteIds = new Set(entityType === "site" ? [entityId] : []);
    const deviceIds = new Set(
      entityType === "site"
        ? state.devices.filter((device) => device.siteId === entityId).map((device) => device.id)
        : entityType === "device"
          ? [entityId]
          : [],
    );
    const affectedInterfaces =
      entityType === "interface"
        ? state.interfaces.filter((entry) => entry.id === entityId)
        : interfacesForDevices(deviceIds);
    const interfaceIds = new Set(affectedInterfaces.map((entry) => entry.id));

    for (const link of linkedTo(siteIds, deviceIds, interfaceIds))
      addDelete(commands, labels, seen, "rfLink", link.id, `RF link: ${link.name}`);
    for (const address of state.ipAddresses.filter((entry) => interfaceIds.has(entry.interfaceId)))
      addDelete(commands, labels, seen, "ipAddress", address.id, `IP address: ${address.address}`);
    for (const networkInterface of affectedInterfaces)
      addDelete(
        commands,
        labels,
        seen,
        "interface",
        networkInterface.id,
        `Interface: ${networkInterface.name}`,
      );
    for (const device of state.devices.filter((entry) => deviceIds.has(entry.id)))
      addDelete(commands, labels, seen, "device", device.id, `Device: ${device.name}`);
  }

  if (entityType === "ipPrefix") {
    for (const address of state.ipAddresses.filter((entry) => entry.prefixId === entityId))
      addDelete(commands, labels, seen, "ipAddress", address.id, `IP address: ${address.address}`);
  }

  const entity = entityForType(state, entityType, entityId);
  if (!entity) throw new Error(`Cannot delete missing ${entityType} '${entityId}'`);
  const primaryLabel =
    "name" in entity && typeof entity.name === "string"
      ? entity.name
      : "address" in entity
        ? entity.address
        : "cidr" in entity
          ? entity.cidr
          : entity.id;
  addDelete(commands, labels, seen, entityType, entityId, `${entityType}: ${primaryLabel}`);
  return { commands, labels };
}

export function currentRevision(ledger: ProjectLedger): number {
  return currentSnapshot(ledger).revision;
}
