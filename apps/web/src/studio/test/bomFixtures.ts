import type { EquipmentConfiguration } from "@ayrical-rf/catalog-core";
import {
  PROJECT_SCHEMA_VERSION,
  type ProjectEquipmentBinding,
  type ProjectState,
  type Provenance,
} from "@ayrical-rf/project-core";

export const DEMO_5_PRODUCT_ID = "product:demo-5";

const provenance: Provenance = {
  method: "manual",
  actorId: "user:test",
  recordedAt: "2026-08-21T00:00:00.000Z",
};

export function equipmentBinding(configuration?: EquipmentConfiguration): ProjectEquipmentBinding {
  return {
    id: "equipment:demo-5",
    catalogPin: {
      schemaVersion: "1.0.0",
      recordType: "product",
      recordId: DEMO_5_PRODUCT_ID,
      revision: 1,
    },
    catalogSnapshot: {
      schemaVersion: "1.0.0",
      recordType: "product",
      id: DEMO_5_PRODUCT_ID,
      lifecycle: "draft",
      revision: 1,
      provenance: [{ id: "source:demo-5", type: "placeholder", title: "Synthetic radio example" }],
      manufacturerId: "manufacturer:example-radio",
      model: "Demo 5",
      productType: "radio",
    },
    ...(configuration === undefined ? {} : { configuration }),
    displayName: "Demo 5 backhaul radio",
    provenance,
  };
}

/** A two-site, two-end link whose radios share one equipment binding. */
export function bomProjectState(configuration?: EquipmentConfiguration): ProjectState {
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    project: {
      id: "project:bom",
      name: "Ridge backhaul",
      lifecycleState: "proposed",
      createdAt: "2026-08-21T00:00:00.000Z",
      updatedAt: "2026-08-21T00:00:00.000Z",
      tags: [],
    },
    scenarios: [{ id: "baseline", name: "Baseline", state: "draft", provenance }],
    sites: [
      {
        id: "site:north",
        scenarioId: "baseline",
        name: "North Ridge",
        location: { latitude: 39.7, longitude: -105.2 },
        tags: [],
        provenance,
      },
      {
        id: "site:south",
        scenarioId: "baseline",
        name: "South Mesa",
        location: { latitude: 39.6, longitude: -105.1 },
        tags: [],
        provenance,
      },
    ],
    equipment: [equipmentBinding(configuration)],
    devices: [
      {
        id: "device:north",
        scenarioId: "baseline",
        siteId: "site:north",
        name: "North radio",
        role: "radio",
        equipmentId: "equipment:demo-5",
        provenance,
      },
      {
        id: "device:south",
        scenarioId: "baseline",
        siteId: "site:south",
        name: "South radio",
        role: "radio",
        equipmentId: "equipment:demo-5",
        provenance,
      },
    ],
    interfaces: [],
    ipPrefixes: [],
    ipAddresses: [],
    rfLinks: [
      {
        id: "link:ridge",
        scenarioId: "baseline",
        name: "North Ridge — South Mesa",
        kind: "ptp",
        endpointA: { siteId: "site:north", deviceId: "device:north", antennaHeightM: 30 },
        endpointB: { siteId: "site:south", deviceId: "device:south", antennaHeightM: 25 },
        frequencyMHz: 5_800,
        channelWidthMHz: 40,
        state: "proposed",
        provenance,
      },
    ],
    rfDesigns: [],
    rfCalculations: [],
    attachments: [],
  };
}

/** The everyday integrated 1+0 configuration the synthetic rules resolve. */
export const INTEGRATED_1_PLUS_0: EquipmentConfiguration = {
  productId: DEMO_5_PRODUCT_ID,
  topology: "1+0",
  antennaSelection: "integrated",
  centerFrequencyHz: 5_800_000_000,
  channelWidthHz: 40_000_000,
};
