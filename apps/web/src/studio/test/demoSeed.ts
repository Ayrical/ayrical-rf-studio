// Test-only fixture retained from the archived client; never used to initialize browser Studio.
import {
  commitTransaction,
  createEmptyProject,
  createProjectLedger,
  type Device as DomainDevice,
  type Site as DomainSite,
  type NetworkInterface,
  type ProjectCommand,
  type ProjectEquipmentBinding,
  type ProjectLedger,
  type Provenance,
  type RfLink,
} from "@ayrical-rf/project-core";
import { createProjectView } from "../domain/projectView";

const RECORDED_AT = "2026-07-14T15:00:00.000Z";
const SCENARIO_ID = "baseline";

const provenance: Provenance = {
  method: "manual",
  actorId: "user:demo",
  recordedAt: RECORDED_AT,
  notes: "Example data shipped with Ayrical RF Studio; replace it with your own project data.",
};

function equipment(
  id: string,
  manufacturer: string,
  model: string,
  kind: "antenna" | "other" | "radio" | "router",
): ProjectEquipmentBinding {
  const catalogSnapshot = {
    schemaVersion: "1.0.0" as const,
    recordType: "product" as const,
    id,
    lifecycle: "draft" as const,
    revision: 1,
    provenance: [
      {
        id: `source:${id}`,
        type: "placeholder" as const,
        title: "Representative UI identity only; not verified product data",
      },
    ],
    manufacturerId: manufacturer,
    model,
    productType: kind,
  };
  return {
    id,
    catalogPin: {
      schemaVersion: "1.0.0",
      recordType: "product",
      recordId: id,
      revision: 1,
    },
    catalogSnapshot,
    displayName: model,
    provenance,
  };
}

const sites: DomainSite[] = [
  {
    id: "site-lookout",
    scenarioId: SCENARIO_ID,
    name: "Lookout Mountain",
    location: { latitude: 39.7321, longitude: -105.2372 },
    structureType: "tower",
    structureHeightM: 24.384,
    groundElevationM: 2_230,
    tags: ["DEN-001", "backbone"],
    provenance,
  },
  {
    id: "site-north-ridge",
    scenarioId: SCENARIO_ID,
    name: "North Ridge POP",
    location: { latitude: 39.8666, longitude: -104.9978 },
    structureType: "tower",
    structureHeightM: 36.576,
    groundElevationM: 1_610.56,
    tags: ["DEN-014", "planned"],
    provenance,
  },
];

const equipmentRecords = [
  equipment("equipment:demo-11-lookout", "manufacturer:example-radio", "Demo 11", "radio"),
  equipment("equipment:demo-11-ridge", "manufacturer:example-radio", "Demo 11", "radio"),
  equipment("equipment:demo-router", "manufacturer:example-networks", "Demo Router", "router"),
  equipment("equipment:custom-router", "Internal", "Custom routing appliance", "router"),
  {
    ...equipment("equipment:demo-sector", "manufacturer:example-radio", "Demo Sector AP", "radio"),
    overrides: {
      fields: {
        networkFunction: "ptmp-access-point",
        sectorLabel: "South sector",
        azimuthDeg: 180,
        beamwidthDeg: 90,
        subscriberCapacity: "not-modeled",
        interference: "not-modeled",
      },
      reason: "Define the representative PTMP access role used by the default project.",
      provenance,
    },
  },
  {
    ...equipment(
      "equipment:demo-terminal",
      "manufacturer:example-networks",
      "Demo Terminal",
      "router",
    ),
    overrides: {
      fields: {
        networkFunction: "backup-egress",
        failoverConfiguration: "not-recorded",
        routingPolicy: "not-recorded",
        serviceAvailability: "not-modeled",
        capacity: "not-modeled",
      },
      reason: "Define backup-egress intent without claiming that failover is configured.",
      provenance,
    },
  },
];

const devices: DomainDevice[] = [
  {
    id: "dev-lookout-radio",
    scenarioId: SCENARIO_ID,
    siteId: "site-lookout",
    name: "North Ridge Radio",
    role: "radio",
    equipmentId: "equipment:demo-11-lookout",
    provenance,
  },
  {
    id: "dev-lookout-switch",
    scenarioId: SCENARIO_ID,
    siteId: "site-lookout",
    name: "Core Switch",
    role: "switch",
    equipmentId: "equipment:demo-router",
    provenance,
  },
  {
    id: "dev-lookout-ptmp-ap",
    scenarioId: SCENARIO_ID,
    siteId: "site-lookout",
    name: "South Sector PTMP AP",
    role: "radio",
    equipmentId: "equipment:demo-sector",
    notes:
      "90° PTMP access-point sector serving planned subscribers. Coverage, loading, interference, and capacity are not modeled.",
    provenance,
  },
  {
    id: "dev-lookout-standby",
    scenarioId: SCENARIO_ID,
    siteId: "site-lookout",
    name: "Demo Backup Egress",
    role: "router",
    equipmentId: "equipment:demo-terminal",
    notes:
      "Planned backup egress only. Automatic failover, routing policy, service availability, and capacity are not modeled.",
    provenance,
  },
  {
    id: "dev-ridge-radio",
    scenarioId: SCENARIO_ID,
    siteId: "site-north-ridge",
    name: "Lookout Backhaul",
    role: "radio",
    equipmentId: "equipment:demo-11-ridge",
    provenance,
  },
  {
    id: "dev-ridge-router",
    scenarioId: SCENARIO_ID,
    siteId: "site-north-ridge",
    name: "POP Router",
    role: "router",
    equipmentId: "equipment:custom-router",
    provenance,
  },
];

const interfaces: NetworkInterface[] = devices.map((device) => {
  const name =
    device.id === "dev-lookout-ptmp-ap"
      ? "sector-1"
      : device.id === "dev-lookout-standby"
        ? "backup-wan"
        : "management";
  return {
    id: `interface:${device.id}`,
    deviceId: device.id,
    name,
    kind: device.role === "radio" ? "wireless" : "ethernet",
    vlanIds: [42],
    provenance,
  };
});

const managementAddresses = [
  "10.42.1.12",
  "10.42.1.1",
  "10.42.1.21",
  "10.42.1.253",
  "10.42.14.12",
  "10.42.14.1",
];

const rfLink: RfLink = {
  id: "link-lookout-north",
  scenarioId: SCENARIO_ID,
  name: "Lookout ↔ North Ridge",
  kind: "licensed-microwave",
  endpointA: {
    siteId: "site-lookout",
    deviceId: "dev-lookout-radio",
    interfaceId: "interface:dev-lookout-radio",
    antennaHeightM: 24.384,
  },
  endpointB: {
    siteId: "site-north-ridge",
    deviceId: "dev-ridge-radio",
    interfaceId: "interface:dev-ridge-radio",
    antennaHeightM: 36.576,
  },
  frequencyMHz: 11_175,
  channelWidthMHz: 40,
  txPowerDbm: 20,
  polarization: "vertical",
  targetAvailabilityPercent: 99.99,
  state: "proposed",
  provenance,
};

export function createDemoLedger(): ProjectLedger {
  const state = createEmptyProject({
    projectId: "project:colorado-north",
    name: "Backbone Expansion",
    description: "Representative local-first planning project",
    createdAt: RECORDED_AT,
    actorId: "user:demo",
    scenarioId: SCENARIO_ID,
  });
  const commands: ProjectCommand[] = [
    ...equipmentRecords.map(
      (entity): ProjectCommand => ({ type: "put-entity", entityType: "equipment", entity }),
    ),
    ...sites.map((entity): ProjectCommand => ({ type: "put-entity", entityType: "site", entity })),
    ...devices.map(
      (entity): ProjectCommand => ({ type: "put-entity", entityType: "device", entity }),
    ),
    ...interfaces.map(
      (entity): ProjectCommand => ({ type: "put-entity", entityType: "interface", entity }),
    ),
    {
      type: "put-entity",
      entityType: "ipPrefix",
      entity: {
        id: "prefix:management",
        scenarioId: SCENARIO_ID,
        cidr: "10.42.0.0/16",
        name: "Management",
        vlanId: 42,
        provenance,
      },
    },
    ...managementAddresses.map(
      (address, index): ProjectCommand => ({
        type: "put-entity",
        entityType: "ipAddress",
        entity: {
          id: `ip:${address}`,
          address,
          interfaceId: interfaces[index]?.id ?? "",
          prefixId: "prefix:management",
          role: "management",
          provenance,
        },
      }),
    ),
    { type: "put-entity", entityType: "rfLink", entity: rfLink },
  ];
  return commitTransaction(createProjectLedger(state), commands, {
    transactionId: "transaction:demo-seed",
    actorId: "user:demo",
    actorType: "human",
    occurredAt: RECORDED_AT,
    expectedRevision: 0,
    reason: "Create representative project for the desktop vertical slice",
  });
}

export function createDemoProjectView() {
  return createProjectView(createDemoLedger());
}
